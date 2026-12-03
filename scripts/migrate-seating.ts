import { config } from "dotenv";
config({ path: ".env.local" });

/**
 * Migración idempotente: orden manual dentro de las mesas y sillas de quien no viene.
 *
 * Pasos:
 *   1. Columna users.seat_order (orden manual en la mesa; nulo = automático por familia).
 *   2. Libera la silla de quien ya avisó que no viene (misma regla que `declined`
 *      en src/lib/attendance.ts): desde ahora se libera sola al responder.
 *
 * Re-ejecutable sin efectos secundarios:  npx tsx scripts/migrate-seating.ts
 */
const DECLINED_SEATED = `table_id IS NOT NULL
  AND COALESCE(is_confirmed, 0) = 0
  AND family_id IN (SELECT id FROM families WHERE global_rsvp_status <> 'PENDING')`;

async function main() {
  console.log("Migrando mesas...");

  const { sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");

  const cols = await db.all<{ name: string }>(sql.raw("PRAGMA table_info(users)"));
  if (cols.some((c) => c.name === "seat_order")) {
    console.log("  users.seat_order ya existe.");
  } else {
    await db.run(sql.raw("ALTER TABLE users ADD COLUMN seat_order integer"));
    console.log("  users.seat_order creada.");
  }

  const rows = await db.all<{ id: number; name: string; table_id: number }>(
    sql.raw(`SELECT id, name || ' ' || last_name AS name, table_id FROM users WHERE ${DECLINED_SEATED}`),
  );
  if (rows.length === 0) {
    console.log("  Nadie que no viene ocupa silla.");
  } else {
    for (const r of rows) console.log(`  Libera silla: ${r.name} (mesa id ${r.table_id})`);
    await db.run(sql.raw(`UPDATE users SET table_id = NULL, seat_order = NULL WHERE ${DECLINED_SEATED}`));
    console.log(`  ${rows.length} silla(s) liberada(s).`);
  }

  console.log("Listo.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
