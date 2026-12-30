import type { Extracted, ParsedDoc, ParsedTrade, Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { fileRoutes } from "./routes/files";
import { addFile, asOwner, hid, integration, ownerMiddleware, routes, parseFile } from "./int-support";


// Synthetic data only.
const words: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
const extract = async () => ({ pdf: words, ocr: false });

const buy = (date: string, commission: number, over: Partial<ParsedTrade> = {}): ParsedTrade => ({ kind: "buy", date, isin: "CH0000000001", units: 10, gross: 100000, commission, tax: 0, total: -(100000 + commission), ...over });
const custody = (date: string, gross: number): ParsedTrade => ({ kind: "fee", date, gross, commission: 0, tax: 0, total: -gross });
const evidence = (trades: ParsedTrade[], over: Record<string, unknown> = {}) =>
  ({ kind: "evidence", doc: "dep", account: "DEPOT 1", fields: {}, trades, holdings: [], boxes: [], checks: [], reconciled: true, txns: [], ...over }) as unknown as ParsedDoc;
const parseWith = (doc: ParsedDoc) => () => doc;

integration("fee ledger and spending views", (db) => {
  test("a reconciled fund document writes fees, /fees sums them as strings, and the same document in a second file counts once", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "fees-a";
    const doc = evidence([buy("2025-03-14", 150), buy("2025-03-20", 300, { units: 5, total: -100300 }), custody("2024-12-31", 2000)]);
    const f1 = await addFile(sql, owner, "dep-1.pdf", "dep", "application/pdf", "fees-a-1");
    await parseFile(sql, f1, extract, parseWith(doc));
    await parseFile(sql, f1, extract, parseWith(doc)); // re-parse replaces
    const f2 = await addFile(sql, owner, "dep-1-copy.pdf", "dep", "application/pdf", "fees-a-2");
    await parseFile(sql, f2, extract, parseWith(doc));
    const res = await call(owner, "GET", "/fees");
    expect(res.status).toBe(200);
    expect(res.json.fees).toEqual([
      { year: 2025, kind: "commission", amount: "450", n: 2 },
      { year: 2024, kind: "custody", amount: "2000", n: 1 },
    ]);
    expect(typeof res.json.fees[0].amount).toBe("string");
    // Evidence only: no booking, no statement.
    expect((await sql`select count(*)::int as n from transactions where household_id = ${hid(sql, owner)}`)[0]!.n).toBe(0);
  });

  test("a document that does not reconcile writes no fees, and a re-parse that stops reconciling removes them", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "fees-bad";
    const id = await addFile(sql, owner, "dep.pdf", "dep", "application/pdf", "fees-bad");
    await parseFile(sql, id, extract, parseWith(evidence([buy("2025-03-14", 150)])));
    expect((await call(owner, "GET", "/fees")).json.fees).toHaveLength(1);
    await parseFile(sql, id, extract, parseWith(evidence([buy("2025-03-14", 150)], { reconciled: false })));
    expect((await call(owner, "GET", "/fees")).json.fees).toEqual([]);
    expect((await sql`select status from parses where file_id = ${id} and current`)[0]).toEqual({ status: "review" });
  });

  test("amounts beyond 32 bits are exact, as strings", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "fees-big";
    const id = await addFile(sql, owner, "dep.pdf", "dep", "application/pdf", "fees-big");
    await parseFile(sql, id, extract, parseWith(evidence([buy("2025-03-14", 5_000_000_001), buy("2025-03-15", 5_000_000_002, { units: 3, total: -1 })])));
    expect((await call(owner, "GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "10000000003", n: 2 }]);
  });

  test("a fee with and without a depot number is kept twice; reparses and copies add nothing", async () => {
    const { sql } = db();
    const call = await routes(sql);
    for (const [owner, order] of [["fees-num-last", [undefined, "DEPOT 1"]], ["fees-num-first", ["DEPOT 1", undefined]]] as const) {
      for (const [i, account] of order.entries()) {
        const doc = parseWith(evidence([buy("2025-03-14", 150)], { account }));
        for (const copy of [0, 1]) {
          const id = await addFile(sql, owner, "dep.pdf", "dep", "application/pdf", `${owner}-${i}-${copy}`);
          await parseFile(sql, id, extract, doc);
          await parseFile(sql, id, extract, doc);
        }
      }
      expect((await call(owner, "GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "300", n: 2 }]);
    }
  });

  test("two depots with the identical trade on one day stay apart", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "fees-depots";
    await parseFile(sql, await addFile(sql, owner, "d1.pdf", "dep", "application/pdf", "fees-d1"), extract, parseWith(evidence([buy("2025-03-14", 150)], { account: "DEPOT 1" })));
    await parseFile(sql, await addFile(sql, owner, "d2.pdf", "dep", "application/pdf", "fees-d2"), extract, parseWith(evidence([buy("2025-03-14", 150)], { account: "DEPOT 2" })));
    expect((await call(owner, "GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "300", n: 2 }]);
  });

  test("fees are owner scoped: another owner's identical document neither collides nor shows", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const doc = evidence([buy("2025-03-14", 150)]);
    await parseFile(sql, await addFile(sql, "fees-own-a", "dep.pdf", "dep", "application/pdf", "fees-own"), extract, parseWith(doc));
    expect((await call("fees-own-b", "GET", "/fees")).json.fees).toEqual([]);
    // Same bytes, other owner: a separate file row, its own fee.
    await parseFile(sql, await addFile(sql, "fees-own-b", "dep.pdf", "dep", "application/pdf", "fees-own"), extract, parseWith(doc));
    expect((await call("fees-own-a", "GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "150", n: 1 }]);
    expect((await call("fees-own-b", "GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "150", n: 1 }]);
  });
});

integration("fee depot assignment", (db) => {
  const rows = async (call: Awaited<ReturnType<typeof routes>>, owner: string) => (await call(owner, "GET", "/fees")).json;

  test("an assigned depot survives a re-parse, adds no row, and another household can neither see nor set it", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const doc = evidence([buy("2025-03-14", 150)], { account: undefined });
    const file = await addFile(sql, "as-a", "dep.pdf", "dep", "application/pdf", "as-a");
    await parseFile(sql, file, extract, parseWith(doc));
    const id = (await rows(call, "as-a")).items[0].id;
    expect((await call("as-b", "PUT", `/fees/${id}/account`, { account: "123.456" })).status).toBe(404);
    expect((await call("as-a", "PUT", `/fees/${id}/account`, { account: "not a depot" })).status).toBe(400);
    expect((await call("as-a", "PUT", `/fees/${id}/account`, {})).status).toBe(400);
    expect((await call("as-a", "PUT", `/fees/${id}/account`, { account: "123.456" })).status).toBe(200);
    await parseFile(sql, file, extract, parseWith(doc));
    const after = await rows(call, "as-a");
    expect(after.items).toHaveLength(1);
    expect(after.items[0]).toMatchObject({ account: null, assigned: "123.456", countedUnder: null });
    expect(after.depots).toEqual(["123.456"]);
    expect((await rows(call, "as-b")).items).toEqual([]);
    expect((await call("as-a", "PUT", `/fees/${after.items[0].id}/account`, { account: null })).status).toBe(200);
    expect((await rows(call, "as-a")).items[0].assigned).toBeNull();
  });

  type Item = { id: string; account: string | null; assigned: string | null; countedUnder: string | null; possibleDuplicate: string | null };
  const flat = (owner: string, sql: Sql) => async (name: string, account: string | undefined) =>
    parseFile(sql, await addFile(sql, owner, `${owner}-${name}`, "dep", "application/pdf", `${owner}-${name}`), extract, parseWith(evidence([custody("2025-03-31", 500)], { account })));

  test("an unnumbered same-day custody fee after a numbered one counts and is flagged", async () => {
    const { sql } = db();
    const call = await routes(sql);
    await flat("as-c", sql)("a", "111");
    await flat("as-c", sql)("b", undefined);
    const got = await rows(call, "as-c");
    expect(got.fees).toEqual([{ year: 2025, kind: "custody", amount: "1000", n: 2 }]);
    expect(got.items.find((f: Item) => f.account === null)).toMatchObject({ countedUnder: null, possibleDuplicate: "111" });
  });

  test("in the other order both count and the unnumbered one is flagged", async () => {
    const { sql } = db();
    const call = await routes(sql);
    await flat("as-d", sql)("a", undefined);
    await flat("as-d", sql)("b", "111");
    const got = await rows(call, "as-d");
    expect(got.fees).toEqual([{ year: 2025, kind: "custody", amount: "1000", n: 2 }]);
    expect(got.items.find((f: Item) => f.account === null)).toMatchObject({ countedUnder: null, possibleDuplicate: "111" });
  });

  test("only a member's assignment to the twin's depot leaves a fee out; another depot keeps both", async () => {
    const { sql } = db();
    const call = await routes(sql);
    await flat("as-e", sql)("a", "111");
    await flat("as-e", sql)("b", undefined);
    const items: Item[] = (await rows(call, "as-e")).items;
    const open = items.find((f) => f.account === null)!;
    expect((await call("as-e", "PUT", `/fees/${items.find((f) => f.account)!.id}/account`, { account: "222" })).status).toBe(409);
    await call("as-e", "PUT", `/fees/${open.id}/account`, { account: "111" });
    expect((await rows(call, "as-e")).fees).toEqual([{ year: 2025, kind: "custody", amount: "500", n: 1 }]);
    await call("as-e", "PUT", `/fees/${open.id}/account`, { account: "222" });
    expect((await rows(call, "as-e")).fees).toEqual([{ year: 2025, kind: "custody", amount: "1000", n: 2 }]);
    // Depot 222's own document arrives: the assigned row stays but is left out, so the fee counts once.
    await flat("as-e", sql)("c", "222");
    const got = await rows(call, "as-e");
    expect(got.fees).toEqual([{ year: 2025, kind: "custody", amount: "1000", n: 2 }]);
    expect(got.items.filter((f: Item) => f.countedUnder === null).map((f: Item) => f.account).sort()).toEqual(["111", "222"]);
  });

  test("an assignment survives a re-parse that fails reconciliation or yields no fees", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const doc = evidence([buy("2025-03-14", 150)], { account: undefined });
    const file = await addFile(sql, "as-f", "dep.pdf", "dep", "application/pdf", "as-f");
    await parseFile(sql, file, extract, parseWith(doc));
    await call("as-f", "PUT", `/fees/${(await rows(call, "as-f")).items[0].id}/account`, { account: "123" });
    for (const broken of [evidence([buy("2025-03-14", 150)], { account: undefined, reconciled: false }), evidence([], { account: undefined })]) {
      await parseFile(sql, file, extract, parseWith(broken));
      expect((await rows(call, "as-f")).items).toEqual([]);
      await parseFile(sql, file, extract, parseWith(doc));
      expect((await rows(call, "as-f")).items[0].assigned).toBe("123");
    }
  });

  test("one depot written with and without dots is listed and stored once", async () => {
    const { sql } = db();
    const call = await routes(sql);
    await flat("as-g", sql)("a", "123.456");
    await parseFile(sql, await addFile(sql, "as-g", "u.pdf", "dep", "application/pdf", "as-g-u"), extract, parseWith(evidence([buy("2025-03-14", 150)], { account: undefined })));
    const open = (await rows(call, "as-g")).items.find((f: Item) => f.account === null);
    expect((await call("as-g", "PUT", `/fees/${open.id}/account`, { account: "123456" })).status).toBe(200);
    expect((await rows(call, "as-g")).depots).toEqual(["123.456"]);
    expect((await sql`select v.value from files f, jsonb_each_text(f.fee_depots) v where f.household_id = ${hid(sql, "as-g")}`).map((r) => r.value)).toEqual(["123.456"]);
  });

  test("a fee private to one person is neither listed for nor assignable by another", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const file = await addFile(sql, "as-p", "dep.pdf", "dep", "application/pdf", "as-p");
    await parseFile(sql, file, extract, parseWith(evidence([buy("2025-03-14", 150)], { account: undefined })));
    const id = (await rows(call, "as-p")).items[0].id;
    const other = await asOwner(sql, "as-p-other");
    await sql`update fees set private_to = ${other.userId} where id = ${id}`;
    expect(await rows(call, "as-p")).toEqual({ fees: [], unconverted: [], items: [], depots: [], sharedDepots: [] });
    expect((await call("as-p", "PUT", `/fees/${id}/account`, { account: "1" })).status).toBe(404);
  });
});

/** An account with one file, ready for direct booking inserts. */
async function ledger(sql: Sql, owner: string) {
  const file = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", `ledger-${owner}`);
  const [acct] = await sql`insert into accounts (household_id, kind, number) values (${hid(sql, owner)}, 'account', ${"CH00" + owner}) returning id`;
  let n = 0;
  return async (date: string, amount: number, category: string, text = "Pizzeria Roma") => {
    const [t] = await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, category_id, dedupe_key)
                          values (${hid(sql, owner)}, ${acct!.id}, ${file}, ${date}, ${amount}, ${text}, ${category}, ${`k${n++}`}) returning id`;
    return t!.id as string;
  };
}

integration("spending and insights netting", (db) => {
  test("a linked payback nets its expense in /spending and /insights, and the income row is dropped", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "net-a";
    const book = await ledger(sql, owner);
    // Baseline months (Dec to Feb), 30.00 of groceries each.
    for (const d of ["2024-12-05", "2025-01-05", "2025-02-05"]) await book(d, -3000, "food.groceries");
    const expense = await book("2025-03-10", -10000, "food.groceries");
    const payback = await book("2025-03-20", 4000, "income.refunds", "MUSTER ANNA");
    await book("2025-03-22", 2500, "income.refunds", "Refund");
    expect((await call(owner, "POST", `/transactions/${expense}/reimbursements`, { incomeId: payback })).status).toBe(200);

    const spending = await call(owner, "GET", "/spending?from=2025-03&to=2025-03");
    expect(spending.json.rows).toEqual([
      { month: "2025-03", category: "food.groceries", amount: "-6000", n: 1 },
      { month: "2025-03", category: "income.refunds", amount: "2500", n: 1 },
    ]);
    expect(spending.json.merchants).toMatchObject([{ merchant: null, category: "food.groceries", spent: "6000", n: 1 }]);

    const insights = await call(owner, "GET", "/insights?month=2025-03");
    expect(insights.status).toBe(200);
    expect(insights.json.month).toBe("2025-03");
    const facts = insights.json.facts as { id: string; statement: string }[];
    expect(facts.find((f) => f.id === "spend.total")?.statement).toBe("Spending in 2025-03 was CHF 60.00.");
    expect(facts.find((f) => f.id === "spend.vs-baseline")?.statement).toContain("CHF 30.00 (100%) above the mean of the previous 3 month(s) with spending, CHF 30.00.");
  });

  test("unlinking restores the full expense, and another owner can neither link nor see", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const [a, b] = ["net-b", "net-c"] as const;
    const bookA = await ledger(sql, a);
    const bookB = await ledger(sql, b);
    const expense = await bookA("2025-03-10", -10000, "food.groceries");
    const payback = await bookA("2025-03-20", 4000, "income.refunds");
    await bookB("2025-03-11", -777, "food.groceries");
    // Owner b cannot link owner a's rows.
    expect((await call(b, "POST", `/transactions/${expense}/reimbursements`, { incomeId: payback })).status).toBe(400);
    expect((await call(b, "GET", `/transactions/${expense}`)).status).toBe(404);
    await call(a, "POST", `/transactions/${expense}/reimbursements`, { incomeId: payback });
    expect((await call(a, "GET", "/spending?from=2025-03&to=2025-03")).json.rows[0]).toMatchObject({ category: "food.groceries", amount: "-6000" });
    // Owner b cannot delete the link either.
    await call(b, "DELETE", `/reimbursements/${payback}`);
    expect((await call(a, "GET", "/spending?from=2025-03&to=2025-03")).json.rows[0]).toMatchObject({ amount: "-6000" });
    await call(a, "DELETE", `/reimbursements/${payback}`);
    const rows = (await call(a, "GET", "/spending?from=2025-03&to=2025-03")).json.rows;
    expect(rows).toContainEqual({ month: "2025-03", category: "food.groceries", amount: "-10000", n: 1 });
    expect((await call(b, "GET", "/spending?from=2025-03&to=2025-03")).json.rows).toEqual([{ month: "2025-03", category: "food.groceries", amount: "-777", n: 1 }]);
    expect((await call("net-nobody", "GET", "/insights?month=2025-03")).json.facts).toEqual([]);
  });
});

integration("money in and spending", (db) => {
  test("uncategorised money in is not netted against spending; a refund in an expense category is", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "in-a";
    const book = await ledger(sql, owner);
    await book("2025-03-10", -10000, "food.groceries");
    await book("2025-03-11", 1500, "food.groceries", "Refund");
    await book("2025-03-12", -2000, "other.uncategorised", "Kiosk Nord");
    await book("2025-03-13", 250000, "other.uncategorised", "MUSTER ANNA");
    const uncategorised = await book("2025-03-14", 40000, "other.uncategorised", "MUSTER ANNA");
    await sql`update transactions set category_id = null where id = ${uncategorised}`;
    // A month with only unknown money in still is a month, with nothing spent.
    await book("2025-04-02", 9000, "other.uncategorised", "MUSTER ANNA");

    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql));
    app.route("/v1", fileRoutes());
    const summary = (await (await app.request("/v1/summary/monthly", { headers: { "x-owner": owner } })).json()) as { months: unknown[] };
    expect(summary.months).toEqual([
      { month: "2025-03", income: null, spending: "10500", saved: null },
      { month: "2025-04", income: null, spending: "0", saved: null },
    ]);
    expect((await call(owner, "GET", "/spending?from=2025-03&to=2025-04")).json.rows).toEqual([
      { month: "2025-03", category: "food.groceries", amount: "-8500", n: 2 },
      { month: "2025-03", category: "other.uncategorised", amount: "-2000", n: 1 },
    ]);
    const facts = (await call(owner, "GET", "/insights?month=2025-03")).json.facts as { id: string; statement: string }[];
    expect(facts.find((f) => f.id === "spend.total")?.statement).toBe("Spending in 2025-03 was CHF 105.00.");
  });
});

integration("paybacks in the monthly summary", (db) => {
  test("a payback of a booking that is not spending does not lower money out", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "back-a";
    const book = await ledger(sql, owner);
    await book("2025-03-10", -10000, "food.groceries");
    const transfer = await book("2025-03-11", -50000, "transfer.own", "MUSTER ANNA");
    const payback = await book("2025-03-12", 40000, "other.uncategorised", "MUSTER ANNA");
    await call(owner, "POST", `/transactions/${transfer}/reimbursements`, { incomeId: payback });

    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql));
    app.route("/v1", fileRoutes());
    const summary = (await (await app.request("/v1/summary/monthly", { headers: { "x-owner": owner } })).json()) as { months: unknown[] };
    expect(summary.months).toEqual([{ month: "2025-03", income: null, spending: "10000", saved: null }]);
  });
});

integration("csv mapping routes", (db) => {
  const mapping = (name: string) => ({
    name,
    account: "CH93 0076 2011 6238 5295 7",
    accountAnchor: { line: 0, column: 2 },
    delimiter: ";",
    skipLines: 2,
    openingBalance: { line: 0, column: 1 },
    closingBalance: { line: 1, column: 1 },
    columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" },
    dateFormat: "DD.MM.YYYY",
    number: { thousands: "'", decimal: "." },
    sign: "signed",
    order: "oldest-first",
  });

  test("PUT replaces by name and appends otherwise, DELETE removes one name, all scoped to the owner", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const names = async (o: string) => (await call(o, "GET", "/csv-mappings")).json.mappings.map((m: { name: string }) => m.name);
    expect(await names("map-a")).toEqual([]);
    expect((await call("map-a", "PUT", "/csv-mappings", mapping("One"))).status).toBe(200);
    expect((await call("map-a", "PUT", "/csv-mappings", mapping("Two"))).status).toBe(200);
    expect((await call("map-a", "PUT", "/csv-mappings", { ...mapping("One"), delimiter: "," })).status).toBe(200);
    expect(await names("map-a")).toEqual(["Two", "One"]);
    expect((await call("map-a", "GET", "/csv-mappings")).json.mappings.find((m: { name: string }) => m.name === "One").delimiter).toBe(",");
    await call("map-b", "PUT", "/csv-mappings", mapping("One"));
    await call("map-b", "DELETE", "/csv-mappings/Two"); // nothing to remove for b, a's is untouched
    expect(await names("map-a")).toEqual(["Two", "One"]);
    await call("map-a", "DELETE", "/csv-mappings/One");
    expect(await names("map-a")).toEqual(["Two"]);
    expect(await names("map-b")).toEqual(["One"]);
    await call("map-a", "DELETE", "/csv-mappings/Two");
    expect(await names("map-a")).toEqual([]);
  });

  test("a mapping without an account anchor is refused and nothing is stored", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const { accountAnchor: _, ...bad } = mapping("Bad");
    expect((await call("map-c", "PUT", "/csv-mappings", bad)).status).toBe(400);
    expect((await call("map-c", "GET", "/csv-mappings")).json.mappings).toEqual([]);
  });

  test("concurrent PUTs of different names all survive", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const names = ["A", "B", "C", "D", "E", "F"];
    await Promise.all(names.map((n) => call("map-d", "PUT", "/csv-mappings", mapping(n))));
    const got = (await call("map-d", "GET", "/csv-mappings")).json.mappings.map((m: { name: string }) => m.name).sort();
    expect(got).toEqual(names);
  });
});
