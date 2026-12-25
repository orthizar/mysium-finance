import { migrate, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";

import { addFile, asOwner, hid, integration, migrateBefore, parseFile, seedOwner } from "./int-support";

// Holdings are one row per security, date and depot. Synthetic data only.
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Depotauszug", x0: 1, y0: 1, x1: 2, y1: 2 }] }, ocr: false });
const statement = (account: string | undefined, units = 10, value = 100000) => () =>
  ({
    kind: "evidence", doc: "dep_holdings", date: "2025-03-31", account, fields: {}, boxes: [], trades: [], txns: [], reconciled: true,
    checks: [{ name: "positions = Total", ok: true, expected: 1, actual: 1 }],
    holdings: [{ date: "2025-03-31", isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units, price: 100, value }],
  }) as unknown as ParsedDoc;

integration("holdings per depot", (db) => {
  let n = 0;
  const file = (owner: string) => addFile(db().sql, owner, "depot.pdf", "dep", "application/pdf", `holdings-${++n}`);
  const rows = async (owner: string) =>
    (await db().sql`select to_jsonb(h)->>'account' as account, value::text as value from holdings h where household_id = ${hid(db().sql, owner)} order by 1 nulls first, h.value`).map((r) => ({ ...r }));
  const upload = async (owner: string, doc: ReturnType<typeof statement>) => {
    const id = await file(owner);
    await parseFile(db().sql, id, extract, doc);
    return id;
  };

  test("the same security on the same date in two depots is kept twice", async () => {
    await upload("h-two", statement("111.111"));
    await upload("h-two", statement("222.222", 5, 50000));
    expect(await rows("h-two")).toEqual([{ account: "111.111", value: "100000" }, { account: "222.222", value: "50000" }]);
  });

  test("a second copy and a reparse of one depot statement never double count", async () => {
    const a = await upload("h-copy", statement("111.111"));
    await upload("h-copy", statement("111.111"));
    await parseFile(db().sql, a, extract, statement("111.111"));
    expect(await rows("h-copy")).toEqual([{ account: "111.111", value: "100000" }]);
  });

  test("the fund documents' dashed depot number and the bare digits are one depot, also after a reparse", async () => {
    const a = await upload("h-dash", statement(undefined));
    await parseFile(db().sql, a, extract, statement("12-345678-9"));
    await upload("h-dash", statement("123456789"));
    expect(await rows("h-dash")).toEqual([{ account: "12-345678-9", value: "100000" }]);
  });

  test("without a depot number one position counts once, whatever the content", async () => {
    const a = await upload("h-none", statement(undefined));
    await upload("h-none", statement(undefined));
    await parseFile(db().sql, a, extract, statement(undefined));
    expect(await rows("h-none")).toEqual([{ account: null, value: "100000" }]);
    await upload("h-none", statement(undefined, 5, 50000));
    await upload("h-none", statement("111.111", 5, 50000));
    expect(await rows("h-none")).toEqual([{ account: null, value: "100000" }]);
    await upload("h-mixed", statement("111.111"));
    await upload("h-mixed", statement(undefined, 5, 50000));
    expect(await rows("h-mixed")).toEqual([{ account: "111.111", value: "100000" }]);
  });

  test("a second depot skipped against an unnumbered row is stored once that row has its number", async () => {
    const one = await upload("h-order", statement(undefined));
    const two = await upload("h-order", statement("222.222", 5, 50000));
    await parseFile(db().sql, one, extract, statement("111.111"));
    await parseFile(db().sql, two, extract, statement("222.222", 5, 50000));
    expect(await rows("h-order")).toEqual([{ account: "111.111", value: "100000" }, { account: "222.222", value: "50000" }]);
  });

  test("a position without and with a depot number counts once, in either order", async () => {
    await upload("h-up", statement(undefined));
    await upload("h-up", statement("111.111"));
    expect(await rows("h-up")).toEqual([{ account: "111.111", value: "100000" }]);
    await upload("h-up", statement(undefined));
    expect(await rows("h-up")).toEqual([{ account: "111.111", value: "100000" }]);
  });

  /** A household with a second member whose files are private to them. */
  const household = async (name: string) => {
    const sql = db().sql;
    const anna = await asOwner(sql, name);
    const [bea] = await sql`insert into users (username) values (${name + "-bea"}) returning id`;
    await sql`insert into memberships (household_id, user_id, role) values (${anna.householdId}, ${bea!.id}, 'member')`;
    const privately = async (user: string, doc: ReturnType<typeof statement>) => {
      const id = await file(name);
      await sql`update files set private_to = ${user}, uploaded_by = ${user} where id = ${id}`;
      await parseFile(sql, id, extract, doc);
      return id;
    };
    return { anna: anna.userId, bea: bea!.id as string, privately };
  };

  test("another member's private depot is kept, with and without a depot number", async () => {
    const h = await household("h-priv");
    await h.privately(h.anna, statement("111.111"));
    await h.privately(h.bea, statement("222.222"));
    expect(await rows("h-priv")).toEqual([{ account: "111.111", value: "100000" }, { account: "222.222", value: "100000" }]);
    const g = await household("h-priv-none");
    await g.privately(g.anna, statement(undefined));
    await g.privately(g.bea, statement(undefined));
    await g.privately(g.bea, statement(undefined));
    expect((await rows("h-priv-none")).length).toBe(2);
  });

  const buy = (account: string | undefined) => () =>
    ({
      ...statement(account)(), doc: "dep_buy", holdings: [],
      trades: [{ kind: "buy", date: "2025-03-14", isin: "CH0000000001", name: "Muster Fonds", units: 1, price: 1000, gross: 100000, commission: 150, tax: 0, total: -100150 }],
    }) as unknown as ParsedDoc;
  const ledger = async (owner: string) => {
    const sql = db().sql;
    const q = async (t: string) => (await sql.unsafe(`select to_jsonb(x)->>'account' as a from ${t} x where household_id = (select id from households where legacy_owner = $1) order by 1 nulls first`, [owner])).map((r) => r.a as string | null);
    return { trades: await q("trades"), fees: await q("fees") };
  };
  /** A numbered fee and an unnumbered one are both kept; the trade counts once. */
  const split = (trades: (string | null)[], ...fees: (string | null)[]) => ({ trades, fees });
  const both = (...a: (string | null)[]) => ({ trades: a, fees: a });

  test("an identical trade in a second depot is kept; copies and reparses count once", async () => {
    const a = await upload("t-two", buy("111.111"));
    await upload("t-two", buy("222.222"));
    await upload("t-two", buy("222.222"));
    await upload("t-two", buy(undefined));
    await parseFile(db().sql, a, extract, buy("111.111"));
    expect(await ledger("t-two")).toEqual(split(["111.111", "222.222"], null, "111.111", "222.222"));
  });

  test("a confirmation without and with a depot number counts once, in either order", async () => {
    await upload("t-up", buy(undefined));
    await upload("t-up", buy(undefined));
    expect(await ledger("t-up")).toEqual(both(null));
    await upload("t-up", buy("111.111"));
    await upload("t-up", buy(undefined));
    expect(await ledger("t-up")).toEqual(split(["111.111"], null, "111.111"));
  });

  test("an identical trade in another member's private depot is kept, with and without a number", async () => {
    const h = await household("t-priv");
    await h.privately(h.anna, buy("111.111"));
    await upload("t-priv", buy("222.222"));
    expect(await ledger("t-priv")).toEqual(both("111.111", "222.222"));
    const g = await household("t-priv-none");
    await g.privately(g.anna, buy(undefined));
    await g.privately(g.bea, buy(undefined));
    await g.privately(g.bea, buy(undefined));
    expect(await ledger("t-priv-none")).toEqual(both(null, null));
  });

  test("a private numbered copy of a shared confirmation without a number is not counted again", async () => {
    const h = await household("t-scope");
    await upload("t-scope", buy(undefined));
    await h.privately(h.anna, buy("111.111"));
    expect(await ledger("t-scope")).toEqual(split([null], null, "111.111"));
  });

  /** A whole fund document: one holding, one trade with a commission. */
  const fund = (account: string | undefined) => () =>
    ({ ...(statement(account)() as object), trades: (buy(account)() as unknown as { trades: unknown[] }).trades }) as unknown as ParsedDoc;
  const seenBy = async (user: string, owner: string) => {
    const out: Record<string, number> = {};
    for (const t of ["holdings", "trades", "fees"]) {
      const [r] = await db().sql.unsafe(`select count(*)::int as n from ${t} where household_id = (select id from households where legacy_owner = $1) and (private_to is null or private_to = $2)`, [owner, user]);
      out[t] = r!.n as number;
    }
    return out;
  };
  const ONCE = { holdings: 1, trades: 1, fees: 1 };

  test("a shared copy after a private unnumbered one never counts twice for its owner", async () => {
    const h = await household("f1");
    await h.privately(h.anna, fund(undefined));
    const shared = await upload("f1", fund(undefined));
    expect(await seenBy(h.anna, "f1")).toEqual(ONCE);
    await parseFile(db().sql, shared, extract, fund(undefined));
    expect(await seenBy(h.anna, "f1")).toEqual(ONCE);
    const g = await household("f1-numbered");
    await g.privately(g.anna, fund("111.111"));
    await upload("f1-numbered", fund(undefined));
    expect(await seenBy(g.anna, "f1-numbered")).toEqual({ ...ONCE, fees: 2 });
  });

  test("a numbered shared copy never removes a shared row it cannot replace", async () => {
    const h = await household("f2");
    await upload("f2", fund(undefined));
    // The state old data can be in: another member's private numbered rows beside the shared unnumbered ones.
    const hidden = await h.privately(h.anna, statement(undefined, 0, 0));
    const sql = db().sql;
    await sql`delete from holdings where file_id = ${hidden}`;
    await sql`insert into holdings (household_id, private_to, file_id, account, as_of, isin, name, currency, units, price, value) select household_id, ${h.anna}, ${hidden}, '111.111', as_of, isin, name, currency, units, price, value from holdings where household_id = ${hid(sql, "f2")}`;
    await sql`insert into trades (household_id, private_to, file_id, account, kind, trade_date, gross, total, dedupe_key) select household_id, ${h.anna}, ${hidden}, '111.111', kind, trade_date, gross, total, dedupe_key from trades where household_id = ${hid(sql, "f2")}`;
    await sql`insert into fees (household_id, private_to, file_id, account, kind, fee_date, amount, dedupe_key) select household_id, ${h.anna}, ${hidden}, '111.111', kind, fee_date, amount, replace(dedupe_key, '||commission', '|111.111|commission') from fees where household_id = ${hid(sql, "f2")}`;
    await upload("f2", fund("111.111"));
    expect(await seenBy(h.bea, "f2")).toEqual(ONCE);
  });

  test("the household lock is taken before a reparse deletes anything", async () => {
    const id = await upload("f4", fund("111.111"));
    const sql = db().sql;
    const { householdId } = await asOwner(sql, "f4");
    let parse!: Promise<unknown>;
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`evidence|${householdId}`}, 0))`;
      parse = parseFile(sql, id, extract, fund("111.111"));
      let waiting = 0;
      for (let i = 0; i < 200 && !waiting; i++) {
        await Bun.sleep(25);
        waiting = (await sql`select 1 from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`).length;
      }
      expect(waiting).toBe(1);
      // The waiting parse holds no row lock yet: nothing of the file is deleted or claimed.
      for (const t of ["holdings", "trades", "fees", "parses"]) await tx.unsafe(`select 1 from ${t} where file_id = $1 for update nowait`, [id]);
    });
    await parse;
  });

  test("a private numbered copy never removes a shared row without a number", async () => {
    const h = await household("h-scope");
    await upload("h-scope", statement(undefined));
    await h.privately(h.anna, statement("111.111"));
    expect(await rows("h-scope")).toEqual([{ account: null, value: "100000" }]);
  });
});

integration(
  "migration 017",
  (db) => {
    test("keeps existing rows without a depot number and queues a reparse of fund documents", async () => {
      const { sql, owner } = db();
      await migrateBefore(owner, "007");
      await seedOwner(sql, "h-old", 1);
      await migrateBefore(owner, "017");
      await sql`update parses set summary = '{"kind":"evidence","doc":"dep_buy"}'`;
      await sql`delete from jobs`;
      await migrate(owner);
      // Running 017 again changes nothing and queues nothing twice.
      const script = await Bun.file(new URL("../../core/src/db/migrations/017_holdings_per_depot.sql", import.meta.url)).text();
      await owner.unsafe(script);
      expect((await sql`select account from holdings`).map((r) => ({ ...r }))).toEqual([{ account: null }]);
      expect((await sql`select account from trades`).map((r) => ({ ...r }))).toEqual([{ account: null }]);
      const [f] = await sql`select id, household_id from files`;
      // Two passes: the second restores what the first skipped against a row that had no number yet.
      const job = { kind: "parse", payload: { fileId: f!.id }, household_id: f!.household_id };
      expect((await sql`select kind, payload, household_id from jobs order by id`).map((r) => ({ ...r }))).toEqual([job, job]);
    });
  },
  { migrate: false },
);
