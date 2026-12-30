import { migrate } from "@finance/core";
import { expect, test } from "bun:test";
import { seedCategories } from "./categorise-job";
import { DATABASE_URL, freshDb, migrateBefore, SKIP_REASON } from "./int-support";

/** 034 backfills each source's own line, past row-level security. Synthetic data only. */
const run = DATABASE_URL || process.env.REQUIRE_DATABASE ? test : test.skip;

run(`034 keeps what is stored and gives each owning source its line${DATABASE_URL ? "" : `. ${SKIP_REASON}`}`, async () => {
  const db = await freshDb({ migrate: false });
  try {
    await migrateBefore(db.owner, "034");
    const { sql } = db;
    const [h] = await sql`insert into households (name) values ('MUSTER') returning id`;
    const file = async (kind: string) =>
      (await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${h!.id}, ${crypto.randomUUID()}, 'x', 'application/pdf', 1, ${kind}) returning id`)[0]!.id as string;
    const [own, other] = [await file("rep"), await file("rep")];
    const [a] = await sql`insert into accounts (household_id, kind, number) values (${h!.id}, 'account', 'CH9300762011623852957') returning id`;
    await sql`insert into statements (household_id, account_id, file_id, opening, closing, reconciled) values (${h!.id}, ${a!.id}, ${own}, 1000, 500, true)`;
    const [t] = await sql`insert into transactions (household_id, account_id, file_id, booking_date, value_date, amount, text, details, boxes, dedupe_key)
      values (${h!.id}, ${a!.id}, ${own}, '2025-01-10', '2025-01-11', -500, 'Kaffee Muster', ${["Pizzeria Roma"]}, ${sql.json([{ page: 1, x0: 1, y0: 1, x1: 2, y1: 2 }])}, 'k|1') returning id`;
    // A second sighting of the same booking: it keeps no line, since the stored wording is not its own.
    await sql`insert into booking_sources (household_id, transaction_id, file_id, kind, amount, currency, date, merchant) values (${h!.id}, ${t!.id}, ${other}, 'statement', -500, 'CHF', '2025-01-10', 'Kaffee')`;
    const stored = () => sql`select id, file_id, amount::int as amount, text from transactions order by dedupe_key`;
    const before = [...(await stored())];

    await migrate(db.owner);
    await seedCategories(db.owner);

    expect([...(await stored())]).toEqual(before);
    const sources = await sql`select file_id, line from booking_sources order by line is null`;
    expect(sources.map((s) => s.file_id)).toEqual([own, other]);
    expect(sources[0]!.line).toMatchObject({ text: "Kaffee Muster", details: ["Pizzeria Roma"], valueDate: "2025-01-11", boxes: [{ page: 1 }] });
    expect(sources[1]!.line).toBeNull();
    expect((await sql`select opening_dated from statements`).map((r) => r.opening_dated)).toEqual([false]);
    expect(await sql`select 1 from pg_class where relname in ('transactions', 'booking_sources') and relforcerowsecurity`).toHaveLength(2);

    // Bookings made from now on carry their line.
    await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h!.id}, ${a!.id}, ${own}, '2025-01-12', -1, 'Neu', 'k|2')`;
    expect((await sql`select line->>'text' as text from booking_sources where merchant = 'Neu'`)[0]!.text).toBe("Neu");
  } finally {
    await db.drop();
  }
}, 120_000);
