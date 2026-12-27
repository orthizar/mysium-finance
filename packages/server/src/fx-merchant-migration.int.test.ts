import { migrate } from "@finance/core";
import { expect, test } from "bun:test";
import { seedCategories } from "./categorise-job";
import { categoriseHousehold, DATABASE_URL, freshDb, migrateBefore, SKIP_REASON } from "./int-support";

/** 028 rewrites stored names that row-level security would hide from the migrating owner. Synthetic data only. */
const run = DATABASE_URL || process.env.REQUIRE_DATABASE ? test : test.skip;

run(`028 renames foreign card purchases to their merchant and queues a recategorisation${DATABASE_URL ? "" : `. ${SKIP_REASON}`}`, async () => {
  const db = await freshDb({ migrate: false });
  try {
    await migrateBefore(db.owner, "028");
    const { sql } = db;
    const household = async (name: string) => (await sql`insert into households (name) values (${name}) returning id`)[0]!.id as string;
    const hit = await household("MUSTER");
    const other = await household("BEISPIEL");
    const wrong = "BETRAG IN KONTOWÄHRUNG 8.00";
    const add = async (hid: string, key: string, name: string, details: string[]) => {
      const [a] = await sql`insert into accounts (household_id, kind, number) values (${hid}, 'account', ${"CH" + key}) returning id`;
      await sql`insert into transactions (household_id, account_id, booking_date, amount, text, details, counterparty, merchant, dedupe_key)
        values (${hid}, ${a!.id}, '2026-01-01', -812, 'APPLE PAY KAUF/ONLINE-', ${details}, ${name}, 'BETRAG KONTOWÄHRUNG', ${key})`;
    };
    const lines = ["SHOPPING VOM 01.01.2026", "USD 10.00 ZUM KURS VON 0.8000", wrong, "1.5% BEARBEITUNGSZUSCHLAG", "CHF 0.12"];
    await add(hit, "a", wrong, [...lines, "KARTEN NR. XXXX0000", "EXAMPLE* MEMBERSHIP", "INTERNET"]);
    await add(hit, "b", wrong, [...lines, "KARTEN NR. XXXX0000", "MUSTER  SHOP (DE)"]);
    await add(hit, "c", wrong, lines); // no card line
    await add(hit, "d", wrong, [...lines, "KARTEN NR. XXXX0000"]); // nothing after it
    await add(other, "e", "Pizzeria Roma", ["KARTEN NR. XXXX0000", "SOMETHING ELSE"]);

    await migrate(db.owner);
    await seedCategories(db.owner);

    const rows = async () => (await sql`select counterparty, merchant from transactions order by dedupe_key`).map((r) => [r.counterparty, r.merchant]);
    expect((await rows()).map((r) => r[0])).toEqual(["EXAMPLE* MEMBERSHIP", "MUSTER SHOP", wrong, wrong, "Pizzeria Roma"]);
    const queued = await sql`select household_id, payload from jobs where kind = 'categorise'`;
    expect(queued.map((j) => [j.household_id, j.payload.householdId])).toEqual([[hit, hit]]);
    expect(await sql`select 1 from pg_class where relname = 'transactions' and relforcerowsecurity`).toHaveLength(1);

    // The queued job brings the merchant key in line.
    await categoriseHousehold(sql, hit);
    expect((await rows())[0]).toEqual(["EXAMPLE* MEMBERSHIP", "EXAMPLE MEMBERSHIP"]);
  } finally {
    await db.drop();
  }
}, 120_000);
