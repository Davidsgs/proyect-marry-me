// Orden de las personas dentro de una mesa (Mesas y lista para imprimir).
//
// Base automática: familias juntas (por nombre), y dentro de cada una el
// delegado primero, luego adultos, niños y bebés. Si alguien reordenó la mesa a
// mano (users.seat_order), manda ese orden; quien llega después sin orden se
// ubica justo detrás del último de su familia (o al final si su familia no está).

type SeatUser = {
    id: number;
    familyId: number | null;
    role: string;
    ageCategory: string;
    name: string;
    lastName: string;
    seatOrder: number | null;
};

const AGE_RANK: Record<string, number> = { ADULT: 0, CHILD: 1, BABY: 2 };

export function orderSeats<T extends SeatUser>(members: T[], familyName: (familyId: number | null) => string): T[] {
    const auto = [...members].sort(
        (a, b) =>
            familyName(a.familyId).localeCompare(familyName(b.familyId), "es") ||
            (a.familyId ?? 0) - (b.familyId ?? 0) ||
            Number(b.role === "MAIN_GUEST") - Number(a.role === "MAIN_GUEST") ||
            (AGE_RANK[a.ageCategory] ?? 0) - (AGE_RANK[b.ageCategory] ?? 0) ||
            `${a.name} ${a.lastName}`.localeCompare(`${b.name} ${b.lastName}`, "es"),
    );
    const result = auto.filter((u) => u.seatOrder != null).sort((a, b) => a.seatOrder! - b.seatOrder!);
    if (result.length === 0) return auto;
    for (const u of auto) {
        if (u.seatOrder != null) continue;
        const lastOfFamily = result.findLastIndex((x) => x.familyId === u.familyId);
        if (lastOfFamily === -1) result.push(u);
        else result.splice(lastOfFamily + 1, 0, u);
    }
    return result;
}
