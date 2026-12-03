"use server";

import { db } from "@/db";
import { families, users, roles, userRoles, permissions, userPermissions, rsvpEvents } from "@/db/schema";
import { rsvpActor, rsvpEventInsert } from "@/lib/rsvpAudit";
import { and, eq, ne, inArray } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { cachedFamilies, cachedUsers } from "@/lib/data";
import { auth } from "@/auth";
import { hasPermission, BASELINE_ADMIN_PERMS } from "@/lib/permissions";
import { aliasError, slugifyAlias, uniqueAlias } from "@/lib/alias";
import { normalizeEmail } from "@/lib/email";

type UserRole = "ADMIN" | "MAIN_GUEST" | "GUEST";

// Maps the legacy users.role enum to the RBAC roles.key used for permissions.
const ROLE_KEY: Record<UserRole, string> = {
    ADMIN: "admin",
    MAIN_GUEST: "main_guest",
    GUEST: "guest",
};

/**
 * Keeps the RBAC user_roles table in sync with a user's users.role value.
 * Admin/guest gating reads permissions from user_roles, not users.role, so any
 * write to users.role must mirror here or the user gets the wrong permissions
 * (e.g. a new ADMIN with no admin.dashboard permission).
 *
 * Replaces only the user's *system* role link, preserving any custom roles.
 */
async function syncSystemRole(userId: number, role: UserRole) {
    const systemRoles = await db.select().from(roles).where(eq(roles.isSystem, true)).all();
    const target = systemRoles.find((r) => r.key === ROLE_KEY[role]);
    if (!target) {
        console.error(`syncSystemRole: rol de sistema '${ROLE_KEY[role]}' no existe. Ejecuta seed-rbac.`);
        return;
    }
    const systemRoleIds = systemRoles.map((r) => r.id);
    await db.delete(userRoles).where(
        and(eq(userRoles.userId, userId), inArray(userRoles.roleId, systemRoleIds))
    );
    await db.insert(userRoles).values({ userId, roleId: target.id });
}

/**
 * Concede a un usuario todos los permisos editables (todos menos los base).
 * Es el set por defecto de un administrador nuevo: arranca con plenos poderes y
 * luego se restringe con los toggles en Ajustes. Idempotente.
 */
async function grantAllEditablePermissions(userId: number) {
    const baseline = new Set(BASELINE_ADMIN_PERMS);
    const allPerms = await db.select().from(permissions).all();
    const existing = await db.select().from(userPermissions).where(eq(userPermissions.userId, userId)).all();
    const have = new Set(existing.map((e) => e.permissionId));
    for (const perm of allPerms) {
        if (baseline.has(perm.key) || have.has(perm.id)) continue;
        await db.insert(userPermissions).values({ userId, permissionId: perm.id });
    }
}

/** Elimina todos los permisos directos de un usuario (al dejar de ser admin). */
async function clearUserPermissions(userId: number) {
    await db.delete(userPermissions).where(eq(userPermissions.userId, userId));
}

const fetchAllFamilies = cachedFamilies;
const fetchAllUsers = cachedUsers;

function invalidateFamilies() {
    updateTag("families");
    revalidatePath("/admin");
    revalidatePath("/admin/guests");
    revalidatePath("/admin/virtuales");
    revalidatePath("/dashboard");
}

/** Aliases ya usados, para generar uno nuevo sin choques. */
async function takenAliases(): Promise<Set<string>> {
    const rows = await db.select({ alias: users.alias }).from(users).all();
    return new Set(rows.map((r) => r.alias).filter((a): a is string => !!a));
}

function invalidateUsers() {
    updateTag("users");
    revalidatePath("/admin");
    revalidatePath("/admin/guests");
    revalidatePath("/admin/virtuales");
    revalidatePath("/dashboard");
}

export async function createFamily(data: { name: string; alias?: string; globalRsvpStatus: 'PENDING' | 'CONFIRMED' | 'DECLINED'; isVirtual?: boolean }) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "families.write")) {
        throw new Error("Sin permisos");
    }
    const [created] = await db.insert(families).values({
        name: data.name,
        alias: data.alias || "",
        // La invitación virtual no tiene respuesta: siempre Pendiente.
        globalRsvpStatus: data.isVirtual ? "PENDING" : data.globalRsvpStatus,
        isVirtual: Boolean(data.isVirtual),
    }).returning({ id: families.id });
    // Creada ya con respuesta: queda registrado que la puso un administrador.
    if (created && !data.isVirtual && data.globalRsvpStatus !== "PENDING") {
        await rsvpEventInsert({ familyId: created.id, status: data.globalRsvpStatus, actor: await rsvpActor(session?.user?.id, null) });
    }
    invalidateFamilies();
}

export async function updateFamily(id: number, data: { name?: string; alias?: string; delegateUserId?: number | null; globalRsvpStatus?: 'PENDING' | 'CONFIRMED' | 'DECLINED'; showAdultsNote?: boolean; isVirtual?: boolean }) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "families.write")) {
        throw new Error("Sin permisos");
    }

    // Pasar a invitación virtual: la familia deja de ser presencial, así que su
    // respuesta vuelve a Pendiente (con registro si tenía una), nadie figura como
    // que viene y se liberan sus lugares en las mesas. Al volver a presencial
    // queda Pendiente, lista para que el delegado responda.
    if (data.isVirtual !== undefined) {
        const current = (await cachedFamilies()).find((f) => f.id === id);
        if (current && current.isVirtual !== data.isVirtual) {
            const writes = [
                db.update(families).set({ isVirtual: data.isVirtual, globalRsvpStatus: "PENDING" }).where(eq(families.id, id)),
                db.update(users).set({ isConfirmed: false, tableId: null }).where(eq(users.familyId, id)),
            ] as const;
            if (current.globalRsvpStatus !== "PENDING") {
                await db.batch([...writes, rsvpEventInsert({ familyId: id, status: "PENDING", actor: await rsvpActor(session?.user?.id, null) })]);
            } else {
                await db.batch(writes);
            }
            updateTag("tables");
            revalidatePath("/admin/tables");
            invalidateUsers();
            // El cambio de modo ya fijó el estado: se ignora el que venga en el formulario.
            delete data.globalRsvpStatus;
        }
    }

    const updateSet: Record<string, unknown> = {};
    if (data.name !== undefined) updateSet.name = data.name;
    if (data.alias !== undefined) updateSet.alias = data.alias;
    if (data.globalRsvpStatus !== undefined) updateSet.globalRsvpStatus = data.globalRsvpStatus;
    if (data.showAdultsNote !== undefined) updateSet.showAdultsNote = Boolean(data.showAdultsNote);

    let touchedUsers = false;
    if (data.delegateUserId !== undefined) {
        updateSet.delegateUserId = data.delegateUserId;

        // Reset non-admin family members to GUEST. ADMIN role is preserved so admins
        // remain administrators while also being attendees / guests / delegates.
        await db.update(users)
            .set({ role: "GUEST" })
            .where(and(eq(users.familyId, id), ne(users.role, "ADMIN")));

        if (data.delegateUserId !== null) {
            // Only promote to MAIN_GUEST if not already ADMIN. Delegate identity is
            // tracked by families.delegateUserId, not by the role column.
            await db.update(users)
                .set({ role: "MAIN_GUEST" })
                .where(and(eq(users.id, data.delegateUserId), ne(users.role, "ADMIN")));
        }

        // Mirror the role changes into the RBAC user_roles table so members get the
        // correct permissions (e.g. the delegate gains rsvp.confirm_own_family).
        const members = await db.select().from(users).where(eq(users.familyId, id)).all();
        for (const member of members) {
            await syncSystemRole(member.id, member.role as UserRole);
        }
        touchedUsers = true;
    }

    if (Object.keys(updateSet).length > 0) {
        const write = db.update(families).set(updateSet).where(eq(families.id, id));
        if (data.globalRsvpStatus !== undefined) {
            // Cambio de estado desde el panel: siempre es de un administrador
            // (aunque sea delegado de esa familia). Los integrantes siguen al
            // estado (Confirmado = vienen todos; si no, nadie): antes quedaban sin
            // marcar y Mesas los mostraba como «no viene». Auditoría en el mismo viaje.
            const attending = data.globalRsvpStatus === "CONFIRMED";
            const members = (await cachedUsers()).filter((u) => u.familyId === id);
            const actor = await rsvpActor(session?.user?.id, null);
            await db.batch([
                write,
                // No asiste: además se liberan sus sillas en Mesas.
                db.update(users)
                    .set(data.globalRsvpStatus === "DECLINED" ? { isConfirmed: false, tableId: null, seatOrder: null } : { isConfirmed: attending })
                    .where(eq(users.familyId, id)),
                rsvpEventInsert({
                    familyId: id,
                    status: data.globalRsvpStatus,
                    actor,
                    attendees: members.map((m) => ({ userId: m.id, name: `${m.name} ${m.lastName}`.trim(), attending })),
                }),
            ]);
            touchedUsers = true;
        } else {
            await write;
        }
    }

    invalidateFamilies();
    if (touchedUsers) invalidateUsers();
}

export async function getFamilies() {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "families.read")) {
        throw new Error("Sin permisos");
    }
    return await fetchAllFamilies();
}

export async function deleteFamily(id: number) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "families.write")) {
        throw new Error("Sin permisos");
    }
    await db.batch([
        db.delete(rsvpEvents).where(eq(rsvpEvents.familyId, id)),
        db.delete(families).where(eq(families.id, id)),
    ]);
    invalidateFamilies();
    invalidateUsers();
}

// Quien entra a una familia ya confirmada viene (si no, Mesas lo mostraría como
// «no viene» sin que nadie lo haya dicho); en una pendiente o que no asiste, no.
async function attendsOnJoin(familyId: number | null) {
    return (await cachedFamilies()).find((f) => f.id === familyId)?.globalRsvpStatus === "CONFIRMED";
}

export async function createUser(data: { email?: string | null, name: string, lastName: string, familyId: number, role: 'ADMIN' | 'MAIN_GUEST' | 'GUEST', ageCategory?: 'BABY' | 'CHILD' | 'ADULT' }) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "users.write")) {
        throw new Error("Sin permisos");
    }
    const fullname = `${data.name} ${data.lastName}`.trim();
    const email = normalizeEmail(data.email);
    const inserted = await db.insert(users).values({
        alias: uniqueAlias(slugifyAlias(fullname), await takenAliases()),
        email,
        name: data.name,
        lastName: data.lastName,
        fullname,
        familyId: data.familyId,
        isConfirmed: await attendsOnJoin(data.familyId),
        role: data.role,
        ageCategory: data.ageCategory ?? "ADULT",
    }).returning({ id: users.id });

    const newUserId = inserted[0]?.id;
    if (newUserId) {
        await syncSystemRole(newUserId, data.role);
        // Un admin nuevo arranca con todos los permisos editables (se restringen luego).
        if (data.role === "ADMIN") await grantAllEditablePermissions(newUserId);
    }
    invalidateUsers();
}

export async function createManyUsers(
    familyId: number,
    members: { email?: string | null; name: string; lastName: string; role: 'ADMIN' | 'MAIN_GUEST' | 'GUEST'; ageCategory?: 'BABY' | 'CHILD' | 'ADULT' }[]
) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "users.write")) {
        throw new Error("Sin permisos");
    }

    const clean = members.filter((m) => m.name.trim() !== "" || m.lastName.trim() !== "");
    if (clean.length === 0) return;

    const taken = await takenAliases();
    const isConfirmed = await attendsOnJoin(familyId);
    for (const member of clean) {
        const fullname = `${member.name} ${member.lastName}`.trim();
        const email = normalizeEmail(member.email);
        const inserted = await db.insert(users).values({
            alias: uniqueAlias(slugifyAlias(fullname), taken),
            email,
            name: member.name,
            lastName: member.lastName,
            fullname,
            familyId,
            isConfirmed,
            role: member.role,
            ageCategory: member.ageCategory ?? "ADULT",
        }).returning({ id: users.id });

        const newUserId = inserted[0]?.id;
        if (newUserId) {
            await syncSystemRole(newUserId, member.role);
            if (member.role === "ADMIN") await grantAllEditablePermissions(newUserId);
        }
    }

    invalidateUsers();
}

export async function getUsers() {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "users.read")) {
        throw new Error("Sin permisos");
    }
    return await fetchAllUsers();
}

export async function updateUser(id: number, data: { email?: string | null; alias?: string; name?: string; lastName?: string; familyId?: number | null; role?: 'ADMIN' | 'MAIN_GUEST' | 'GUEST'; ageCategory?: 'BABY' | 'CHILD' | 'ADULT' }) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "users.write")) {
        throw new Error("Sin permisos");
    }

    const updateSet: Record<string, unknown> = {};
    if (data.email !== undefined) {
        updateSet.email = normalizeEmail(data.email);
    }
    if (data.alias !== undefined) {
        const alias = data.alias.trim().toLowerCase();
        const err = aliasError(alias);
        if (err) throw new Error(err);
        const clash = await db.select({ id: users.id }).from(users).where(and(eq(users.alias, alias), ne(users.id, id))).get();
        if (clash) throw new Error("Ese alias ya lo usa otra persona");
        updateSet.alias = alias;
    }
    if (data.name !== undefined) updateSet.name = data.name;
    if (data.lastName !== undefined) updateSet.lastName = data.lastName;
    if (data.familyId !== undefined) updateSet.familyId = data.familyId;
    if (data.role !== undefined) updateSet.role = data.role;
    if (data.ageCategory !== undefined) updateSet.ageCategory = data.ageCategory;

    if (data.name !== undefined || data.lastName !== undefined) {
        const current = await db.select().from(users).where(eq(users.id, id)).get();
        const nextName = data.name ?? current?.name ?? "";
        const nextLast = data.lastName ?? current?.lastName ?? "";
        updateSet.fullname = `${nextName} ${nextLast}`.trim();
    }

    // Capturar el rol previo antes de actualizar, para detectar transiciones
    // de/hacia ADMIN y ajustar los permisos directos en consecuencia.
    let prevRole: 'ADMIN' | 'MAIN_GUEST' | 'GUEST' | undefined;
    if (data.role !== undefined) {
        const before = await db.select({ role: users.role }).from(users).where(eq(users.id, id)).get();
        prevRole = before?.role;
    }

    // Si cambia de familia y era delegado de la anterior, esa familia se queda sin
    // delegado (y la persona deja de ser MAIN_GUEST, salvo que sea admin).
    let lostDelegation = false;
    if (data.familyId !== undefined) {
        const before = await db.select({ familyId: users.familyId, role: users.role }).from(users).where(eq(users.id, id)).get();
        if (before && before.familyId !== data.familyId) updateSet.isConfirmed = await attendsOnJoin(data.familyId);
        if (before && before.familyId !== data.familyId && before.familyId != null) {
            const res = await db.update(families)
                .set({ delegateUserId: null })
                .where(and(eq(families.id, before.familyId), eq(families.delegateUserId, id)))
                .returning({ id: families.id });
            lostDelegation = res.length > 0;
            if (lostDelegation && before.role === "MAIN_GUEST" && data.role === undefined) {
                updateSet.role = "GUEST";
            }
        }
    }

    if (Object.keys(updateSet).length > 0) {
        await db.update(users).set(updateSet).where(eq(users.id, id));
    }

    if (lostDelegation) {
        if (updateSet.role === "GUEST") await syncSystemRole(id, "GUEST");
        invalidateFamilies();
    }

    if (data.role !== undefined) {
        await syncSystemRole(id, data.role);
        if (data.role === "ADMIN" && prevRole !== "ADMIN") {
            // Promovido a admin: arranca con todos los permisos editables.
            await grantAllEditablePermissions(id);
        } else if (data.role !== "ADMIN" && prevRole === "ADMIN") {
            // Deja de ser admin: limpiar permisos directos.
            await clearUserPermissions(id);
        }
    }

    invalidateUsers();
}

export async function deleteUser(id: number) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "users.write")) {
        throw new Error("Sin permisos");
    }
    await db.delete(users).where(eq(users.id, id));
    invalidateUsers();
}
