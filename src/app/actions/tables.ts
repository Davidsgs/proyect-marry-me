"use server";

import { db } from "@/db";
import { eventConfig, families, layoutPositions, tables, users } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { declined } from "@/lib/attendance";
import { revalidatePath, updateTag } from "next/cache";
import { cachedTables, cachedUsers, getTablesVisible } from "@/lib/data";
import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";

const fetchAllTables = cachedTables;

function invalidateTables() {
    updateTag("tables");
    updateTag("users");
    updateTag("floor");
    revalidatePath("/admin/tables");
    revalidatePath("/dashboard");
}

export async function getTables() {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.read")) {
        throw new Error("Sin permisos");
    }
    return await fetchAllTables();
}

export async function createTable(data: { number: number; name?: string; capacity?: number; notes?: string; areaId?: number | null }) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    await db.insert(tables).values({
        number: data.number,
        name: data.name ?? "",
        capacity: data.capacity ?? 10,
        notes: data.notes ?? "",
        areaId: data.areaId ?? null,
    });
    invalidateTables();
}

export async function updateTable(id: number, data: { number?: number; name?: string; capacity?: number; notes?: string; areaId?: number | null }) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    const updateSet: Record<string, unknown> = {};
    if (data.number !== undefined) updateSet.number = data.number;
    if (data.name !== undefined) updateSet.name = data.name;
    if (data.capacity !== undefined) updateSet.capacity = data.capacity;
    if (data.notes !== undefined) updateSet.notes = data.notes;
    if (data.areaId !== undefined) updateSet.areaId = data.areaId;

    if (Object.keys(updateSet).length > 0) {
        await db.update(tables).set(updateSet).where(eq(tables.id, id));
    }
    invalidateTables();
}

export async function deleteTable(id: number) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    // Null assignments explicitly: the table_id column was added via ALTER TABLE
    // ADD COLUMN, which in SQLite carries no ON DELETE action, so orphaned rows
    // would otherwise keep pointing at the deleted table and vanish from the UI.
    await db.batch([
        db.update(users).set({ tableId: null, seatOrder: null }).where(eq(users.tableId, id)),
        db.delete(layoutPositions).where(eq(layoutPositions.tableId, id)),
        db.delete(tables).where(eq(tables.id, id)),
    ]);
    invalidateTables();
}

export async function clearTable(id: number) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    await db.update(users).set({ tableId: null, seatOrder: null }).where(eq(users.tableId, id));
    invalidateTables();
}

export async function assignUserToTable(userId: number, tableId: number | null) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    // Al cambiar de mesa pierde el orden manual: se ubica junto a su familia (src/lib/seating.ts).
    await db.update(users).set({ tableId, seatOrder: null }).where(eq(users.id, userId));
    invalidateTables();
}

/**
 * Seats a whole family at a table without exceeding its capacity: fills the
 * remaining seats, and any members that don't fit are left unassigned. The
 * capacity limit is only ever surpassed by an intentional single-person drag
 * (assignUserToTable), never by this bulk action.
 */
export async function assignFamilyToTable(familyId: number, tableId: number | null) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }

    if (tableId === null) {
        await db.update(users).set({ tableId: null, seatOrder: null }).where(eq(users.familyId, familyId));
        invalidateTables();
        return;
    }

    const table = await db.select().from(tables).where(eq(tables.id, tableId)).get();
    if (!table) throw new Error("Mesa no encontrada");

    const [allUsers, family] = await Promise.all([
        db.select().from(users).all(),
        db.select().from(families).where(eq(families.id, familyId)).get(),
    ]);
    const occupancyOthers = allUsers.filter((u) => u.tableId === tableId && u.familyId !== familyId).length;
    const available = Math.max(0, table.capacity - occupancyOthers);

    // Quien avisó que no viene no se sienta.
    const members = allUsers.filter((u) => u.familyId === familyId && !declined(u, family));
    // Members already at this table keep their seat first, so a re-run doesn't
    // needlessly evict someone who already fit.
    const ordered = [
        ...members.filter((u) => u.tableId === tableId),
        ...members.filter((u) => u.tableId !== tableId),
    ];
    const seatIds = ordered.slice(0, available).map((u) => u.id);
    const unseatIds = ordered.slice(available).map((u) => u.id);

    // Quien ya estaba en esa mesa conserva su lugar; quien llega entra junto a su familia.
    const moved = seatIds.filter((id) => allUsers.find((u) => u.id === id)?.tableId !== tableId);
    if (moved.length > 0) await db.update(users).set({ tableId, seatOrder: null }).where(inArray(users.id, moved));
    if (unseatIds.length > 0) await db.update(users).set({ tableId: null, seatOrder: null }).where(inArray(users.id, unseatIds));

    invalidateTables();
}

/** Guarda el orden manual de una mesa: `userIds` en el orden en que se sientan. */
export async function reorderTableSeats(tableId: number, userIds: number[]) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    if (userIds.length === 0) return;
    // Acotado a quien está en esa mesa, aunque el cliente envíe otros ids.
    const [first, ...rest] = userIds.map((id, i) =>
        db.update(users).set({ seatOrder: i }).where(and(eq(users.id, id), eq(users.tableId, tableId))),
    );
    await db.batch([first, ...rest]);
    invalidateTables();
}

/** Muestra u oculta a los invitados su mesa (opción global de Mesas). */
export async function setTablesVisible(visible: boolean) {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "tables.write")) {
        throw new Error("Sin permisos");
    }
    const value = visible ? "true" : "false";
    await db
        .insert(eventConfig)
        .values({ key: "tables_visible", value })
        .onConflictDoUpdate({ target: eventConfig.key, set: { value } });
    updateTag("config");
    revalidatePath("/admin/tables");
    revalidatePath("/dashboard");
}

/**
 * Returns the logged-in user's assigned table plus their tablemates.
 * Gated by session only — a guest may read their own seating, but only once
 * the tables are made visible in Mesas (otherwise null: «estamos organizando»).
 */
export async function getMyTable() {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) return null;

    // Desde caché: sin viajes a la base salvo que cambien mesas o invitados.
    const [allUsers, allTables, visible] = await Promise.all([cachedUsers(), cachedTables(), getTablesVisible()]);
    if (!visible) return null;
    const me = allUsers.find((u) => u.id === userId);
    if (!me?.tableId) return null;

    const table = allTables.find((t) => t.id === me.tableId);
    if (!table) return null;

    const tablemates = allUsers.filter((u) => u.tableId === me.tableId);
    return { table, members: tablemates };
}
