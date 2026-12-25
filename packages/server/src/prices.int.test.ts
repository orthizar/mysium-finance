import { PriceError, zurichDay, type PriceSource } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import { addFile, appOf, asOwner, hid, integration, ownerMiddleware } from "./int-support";
import type { Env } from "./identity";
import { refreshCryptoPrices } from "./prices-job";
import { priceRoutes } from "./routes/prices";

// Prices (RFC 0007) under row-level security, with a fake source. Synthetic data only.
const fake = (quotes: Record<string, string> | Error) => {
  let calls = 0;
  const source: PriceSource = {
    id: "kraken",
    latest: async () => {
      calls++;
      if (quotes instanceof Error) throw quotes;
      return new Map(Object.entries(quotes));
    },
  };
  return { source, calls: () => calls };
};

integration("prices", (db) => {
  const call = async (owner: string, method: string, path: string, body?: unknown) => {
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(db().sql));
    app.route("/v1", priceRoutes());
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const holding = async (owner: string, o: { isin: string; asOf: string; units: string; price: string; value: number; account?: string; currency?: string }) => {
    const sql = db().sql;
    const file = await addFile(sql, owner, "depot.pdf", "dep", "application/pdf", `${owner}-${o.isin}-${o.asOf}-${o.account}`);
    await sql`insert into holdings (household_id, file_id, as_of, isin, name, currency, units, price, value, account)
      values (${hid(sql, owner)}, ${file}, ${o.asOf}, ${o.isin}, 'Muster Fonds', ${o.currency ?? "CHF"}, ${o.units}, ${o.price}, ${o.value}, ${o.account ?? null})`;
  };
  const A = "CH0000000001";

  test("holdings are valued from the latest statement per depot, then from newer entered prices, in Rappen", async () => {
    await asOwner(db().sql, "p-val");
    await holding("p-val", { isin: A, asOf: "2025-01-31", units: "1", price: "90", value: 9000, account: "1" });
    await holding("p-val", { isin: A, asOf: "2025-03-31", units: "3.333", price: "100", value: 33331, account: "1" });
    await holding("p-val", { isin: A, asOf: "2025-03-31", units: "2", price: "110", value: 20500, account: "2", currency: "EUR" });
    let r = await call("p-val", "GET", "/prices");
    expect(r.json.positions.map((p: any) => [p.account, p.value, p.source, p.stale])).toEqual([["1", "33331", "statement", true], ["2", "20500", "statement", true]]);
    expect(r.json.total).toBe("53831");

    // An older price changes nothing; a newer one replaces the statement's, and manual beats CSV.
    await call("p-val", "POST", "/prices", { instrument: A, date: "2025-03-01", price: "1" });
    expect((await call("p-val", "GET", "/prices")).json.total).toBe("53831");
    const today = zurichDay(new Date());
    expect((await call("p-val", "POST", "/prices/import", { csv: `instrument,date,price\n${A},${today},200` })).json).toEqual({ imported: 1 });
    await call("p-val", "POST", "/prices", { instrument: A, date: today, price: "101.005" });
    r = await call("p-val", "GET", "/prices");
    expect(r.json.positions.map((p: any) => [p.value, p.price, p.source, p.stale])).toEqual([["33665", "101.005", "manual", false], ["20201", "101.005", "manual", false]]);
    expect(r.json.total).toBe("53866");

    await call("p-val", "DELETE", `/prices/isin:${A}/${today}`);
    expect((await call("p-val", "GET", "/prices")).json.total).toBe("53831");

    // Another household sees nothing of it.
    expect((await call("p-other", "GET", "/prices")).json).toMatchObject({ total: "0", positions: [], coins: [] });
  });

  test("a position that a tax statement states too is valued once, and the bank's returns without it", async () => {
    await asOwner(db().sql, "p-tax");
    await holding("p-tax", { isin: A, asOf: "2025-12-31", units: "1", price: "100", value: 10000, account: "111.111" });
    await holding("p-tax", { isin: A, asOf: "2025-12-31", units: "1", price: "101", value: 10100, account: "111111" });
    await db().sql`update holdings set source = 'tax' where household_id = ${hid(db().sql, "p-tax")} and value = 10100`;
    const valued = async () => {
      const { json } = await call("p-tax", "GET", "/prices");
      return [json.total, json.positions.map((p: any) => p.value)];
    };
    expect(await valued()).toEqual(["10100", ["10100"]]);
    await db().sql`delete from holdings where household_id = ${hid(db().sql, "p-tax")} and source = 'tax'`;
    expect(await valued()).toEqual(["10000", ["10000"]]);
  });

  test("a tax statement that names the depot by its IBAN states the same position as the account number", async () => {
    await asOwner(db().sql, "p-iban");
    await holding("p-iban", { isin: A, asOf: "2025-12-31", units: "1", price: "100", value: 10000, account: "1162385" });
    await holding("p-iban", { isin: A, asOf: "2025-12-31", units: "1", price: "101", value: 10100, account: "CH9300762011623852957" });
    await db().sql`update holdings set source = 'tax' where household_id = ${hid(db().sql, "p-iban")} and value = 10100`;
    expect((await call("p-iban", "GET", "/prices")).json.total).toBe("10100");
  });

  test("bad input stores nothing", async () => {
    for (const body of [{ instrument: A, date: "2025-01-01", price: 1.5 }, { instrument: A, date: "2999-01-01", price: "1" }, { instrument: "x", date: "2025-01-01", price: "1" }])
      expect((await call("p-bad", "POST", "/prices", body)).status).toBe(400);
    const r = await call("p-bad", "POST", "/prices/import", { csv: `instrument,date,price\n${A},2025-01-01,1\n${A},2025-01-02,0` });
    expect([r.status, r.json.code, r.json.lines]).toEqual([400, "bad_csv", [3]]);
    expect((await db().sql`select count(*)::int n from prices where household_id = ${hid(db().sql, "p-bad")}`)[0]!.n).toBe(0);
  });

  /** What the worker stores for a depot statement: its parse, and its positions. */
  const depot = async (owner: string, date: string, account: string | null, isins: string[], status = "ok") => {
    const sql = db().sql;
    const file = await addFile(sql, owner, "depot.pdf", "dep", "application/pdf", `${owner}-${date}-${account}-${status}`);
    await sql`insert into parses (household_id, file_id, parser, parser_version, status, summary)
      values (${hid(sql, owner)}, ${file}, 'postfinance.dep', 'v', ${status}, ${sql.json({ kind: "evidence", doc: "dep_holdings", date, account })})`;
    for (const isin of isins)
      await sql`insert into holdings (household_id, file_id, as_of, isin, name, currency, units, price, value, account)
        values (${hid(sql, owner)}, ${file}, ${date}, ${isin}, 'Muster Fonds', 'CHF', 1, 1, 100, ${account})`;
  };
  const held = async (owner: string) => (await call(owner, "GET", "/prices")).json.positions.map((p: any) => `${p.instrument.slice(-1)}@${p.account}@${p.statement_date}`);
  const B = "CH0000000002";

  test("sold positions drop out: an emptied depot, and newer statements with or without a depot number", async () => {
    for (const o of ["s-empty", "s-old", "s-new", "s-two"]) await asOwner(db().sql, o);
    await depot("s-empty", "2025-01-31", "1", [A]);
    await depot("s-empty", "2025-01-31", "2", [B]);
    await depot("s-empty", "2025-03-31", "2", []);
    await depot("s-empty", "2025-04-30", "1", [], "review"); // an unreconciled statement removes nothing
    expect(await held("s-empty")).toEqual(["1@1@2025-01-31"]);

    // Rows from before depot numbers were read are superseded by a newer numbered statement.
    await depot("s-old", "2024-12-31", null, [A, B]);
    await depot("s-old", "2025-03-31", "1", [A]);
    expect(await held("s-old")).toEqual(["1@1@2025-03-31"]);

    // A newer statement without a number supersedes the only depot.
    await depot("s-new", "2025-01-31", "1", [A, B]);
    await depot("s-new", "2025-03-31", null, [A]);
    expect(await held("s-new")).toEqual(["1@null@2025-03-31"]);

    // With two depots it says which securities it has, not which depot: only those are replaced.
    await depot("s-two", "2025-01-31", "1", [A]);
    await depot("s-two", "2025-01-31", "2", [B]);
    await depot("s-two", "2025-03-31", null, [A]);
    expect(await held("s-two")).toEqual(["1@null@2025-03-31", "2@2@2025-01-31"]);
  });

  test("an absurd value spoils only its own position, and the price can be deleted", async () => {
    await asOwner(db().sql, "p-huge");
    await holding("p-huge", { isin: A, asOf: "2025-01-31", units: "999999999999", price: "1", value: 100, account: "1" });
    await holding("p-huge", { isin: B, asOf: "2025-01-31", units: "1", price: "1", value: 100, account: "1" });
    const today = zurichDay(new Date());
    expect((await call("p-huge", "POST", "/prices", { instrument: A, date: today, price: "1000000000" })).status).toBe(400);
    await call("p-huge", "POST", "/prices", { instrument: A, date: today, price: "999999999" });
    const r = await call("p-huge", "GET", "/prices");
    expect(r.status).toBe(200);
    expect(r.json.positions.map((p: any) => p.value).sort()).toEqual(["100", null]);
    expect([r.json.total, r.json.incomplete]).toEqual(["100", true]);
    await call("p-huge", "DELETE", `/prices/isin:${A}/${today}`);
    expect((await call("p-huge", "GET", "/prices")).json).toMatchObject({ total: "200", incomplete: false });
  });

  test("a cut-off or oversized CSV is a 400 that says why", async () => {
    const cut = await call("p-csv", "POST", "/prices/import", { csv: 'instrument,date,price\n"CH' });
    expect([cut.status, cut.json.code]).toEqual([400, "unreadable_csv"]);
    const many = await call("p-csv", "POST", "/prices/import", { csv: "instrument,date,price\n" + `${A},2025-01-31,1\n`.repeat(5001) });
    expect([many.status, many.json.code]).toEqual([400, "too_many_rows"]);
  });

  test("one household that cannot be written does not stop the others", async () => {
    await db().sql`delete from price_status`;
    for (const o of ["p-x1", "p-x2"]) await call(o, "PUT", "/prices/coins/BTC");
    await call("p-x1", "PUT", "/prices/coins/BAD");
    await call("p-x2", "PUT", "/prices/coins/ETH");
    // BAD cannot be stored (the column refuses it), whichever household comes first.
    expect(await refreshCryptoPrices(appOf(db().sql), fake({ BTC: "1", ETH: "2", BAD: "0" }).source)).toBe(2);
    const prices = async (o: string) => (await call(o, "GET", "/prices")).json.coins.map((c: any) => [c.instrument, c.price]);
    expect(await prices("p-x2")).toEqual([["crypto:BTC", "1"], ["crypto:ETH", "2"]]);
  });

  test("followed coins are fetched once for all households every 15 minutes; failures show and keep the last price", async () => {
    await db().sql`delete from price_status`;
    for (const o of ["p-c1", "p-c2"]) expect((await call(o, "PUT", "/prices/coins/btc")).status).toBe(200);
    await call("p-c2", "PUT", "/prices/coins/NOPE");
    const app = appOf(db().sql);
    const t0 = new Date();
    const ok = fake({ BTC: "50000.10000", ETH: "1" });
    expect(await refreshCryptoPrices(app, ok.source, t0)).toBe(2);
    expect(ok.calls()).toBe(1);
    expect(await refreshCryptoPrices(app, ok.source, new Date(t0.getTime() + 5 * 60_000))).toBe(0);
    const coins = async (o: string) => (await call(o, "GET", "/prices")).json.coins.map((c: any) => [c.instrument, c.price, c.stale, c.error]);
    expect(await coins("p-c2")).toEqual([["crypto:BTC", "50000.1", false, null], ["crypto:NOPE", null, true, "Kraken has no current CHF price for this coin"]]);

    const down = fake(new PriceError("Kraken answered HTTP 503"));
    expect(await refreshCryptoPrices(app, down.source, new Date(t0.getTime() + 15 * 60_000))).toBe(2);
    expect(await coins("p-c1")).toEqual([["crypto:BTC", "50000.1", false, "Kraken answered HTTP 503"]]);

    // Intraday prices replace each other; recovery clears the error.
    await refreshCryptoPrices(app, fake({ BTC: "60000" }).source, new Date(t0.getTime() + 30 * 60_000));
    expect((await coins("p-c1"))[0]).toEqual(["crypto:BTC", "60000", false, null]);

    await call("p-c1", "DELETE", "/prices/coins/BTC");
    expect(await coins("p-c1")).toEqual([]);
    expect((await coins("p-c2")).length).toBe(2);
  });
});
