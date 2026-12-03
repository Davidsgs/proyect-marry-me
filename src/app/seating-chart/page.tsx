import { PoweredBy } from "@/components/PoweredBy";
import { auth } from "@/auth";
import { WEDDING_DATE_LABEL } from "@/lib/wedding";
import { redirect } from "next/navigation";
import { hasPermission } from "@/lib/permissions";
import { getTables } from "@/app/actions/tables";
import { getFamilies, getUsers } from "@/app/actions/admin";
import { byInvitation } from "@/lib/virtual";
import PrintButton from "./PrintButton";
import { dietaryText } from "@/lib/diet";
import { declined } from "@/lib/attendance";
import { orderSeats } from "@/lib/seating";

export const dynamic = "force-dynamic";

const AGE_TAG: Record<string, string> = { CHILD: "niño", BABY: "bebé" };

export default async function SeatingChartPage() {
    const session = await auth();
    const perms = session?.user?.permissions;
    if (!hasPermission(perms, "tables.read")) {
        redirect("/");
    }

    const [tables, allFamilies, allUsers] = await Promise.all([getTables(), getFamilies(), getUsers()]);
    // Las familias virtuales no ocupan mesa.
    const { families, users } = byInvitation(allFamilies, allUsers, false);

    const familyOf = (id: number | null) => families.find((f) => f.id === id);
    const familyName = (id: number | null) => familyOf(id)?.name ?? "Sin familia";
    // Mismo criterio que Mesas: quien avisó que no viene no figura, y el orden es el de la mesa.
    const seatable = users.filter((u) => u.familyId != null && !declined(u, familyOf(u.familyId)));
    const membersOf = (tableId: number) => orderSeats(seatable.filter((u) => u.tableId === tableId), (id) => familyOf(id)?.name ?? "");
    const unassigned = seatable.filter((u) => u.tableId == null);

    return (
        <div className="min-h-dvh bg-white text-neutral-900 print:bg-white">
            <div className="max-w-5xl mx-auto px-6 py-10 print:px-0 print:py-0">
                <div className="flex items-start justify-between gap-4 mb-8 print:mb-6">
                    <div>
                        <h1 className="font-serif text-4xl leading-tight text-neutral-900">Distribución de mesas</h1>
                        <p className="text-sm text-neutral-600 mt-1">David y Rocío · {WEDDING_DATE_LABEL}</p>
                    </div>
                    <PrintButton />
                </div>

                {tables.length === 0 ? (
                    <p className="text-neutral-500">No hay mesas configuradas.</p>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5 print:grid-cols-2 print:gap-4">
                        {tables.map((table) => {
                            const members = membersOf(table.id);
                            return (
                                <div
                                    key={table.id}
                                    className="border border-neutral-300 rounded-lg p-4 break-inside-avoid"
                                >
                                    <div className="flex items-baseline justify-between border-b border-neutral-200 pb-2 mb-3">
                                        <h2 className="font-serif text-2xl leading-tight">
                                            Mesa {table.number}
                                            {table.name && <span className="text-neutral-600 text-base font-sans"> · {table.name}</span>}
                                        </h2>
                                        <span className="text-xs tabular-nums text-neutral-600">
                                            {members.length}/{table.capacity}
                                        </span>
                                    </div>
                                    {members.length === 0 ? (
                                        <p className="text-sm text-neutral-600">Sin invitados asignados</p>
                                    ) : (
                                        <ol className="space-y-1 text-sm">
                                            {members.map((m, i) => (
                                                <li key={m.id} className="flex justify-between gap-2">
                                                    <span>
                                                        <span className="text-neutral-500 mr-2 tabular-nums">{i + 1}.</span>
                                                        <span>{m.name} {m.lastName}</span>
                                                        {AGE_TAG[m.ageCategory] && (
                                                            <span className="text-neutral-600"> ({AGE_TAG[m.ageCategory]})</span>
                                                        )}
                                                        {dietaryText(m.dietary, m.dietaryNote) && (
                                                            <span className="ml-1 text-xs font-medium"> · {dietaryText(m.dietary, m.dietaryNote)}</span>
                                                        )}
                                                    </span>
                                                    <span className="text-neutral-600 text-xs truncate max-w-[40%] text-right">{familyName(m.familyId)}</span>
                                                </li>
                                            ))}
                                        </ol>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                {unassigned.length > 0 && (
                    <div className="mt-8 border-t border-neutral-300 pt-4 break-inside-avoid">
                        <h2 className="font-serif text-2xl mb-2">Sin mesa ({unassigned.length})</h2>
                        <p className="text-sm text-neutral-600">
                            {unassigned.map((u) => `${u.name} ${u.lastName}`).join(" · ")}
                        </p>
                    </div>
                )}

                <div className="mt-10 flex justify-center text-neutral-600 print:hidden">
                    <PoweredBy />
                </div>
            </div>
        </div>
    );
}
