import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { addFile, asOwner, hid, ingest, integration, ownerMiddleware, parseFile } from "./int-support";
import { fileRoutes } from "./routes/files";
import { money } from "./routes/money";
import { priceRoutes } from "./routes/prices";

// Revolut's crypto export from upload to what the screens read. Invented figures only.

const at = (d: string) => `"${d}, 9:05:00 AM"`;
const csv = (...rows: string[]) => new TextEncoder().encode(["Symbol,Type,Quantity,Price,Value,Fees,Date", ...rows, ""].join("\n"));
const buyChf = `BTC,Buy,0.0200,"50,000.00 CHF","1,000.00 CHF",9.90 CHF,${at("Jan 5, 2025")}`;
const buyUsd = `ETH,Buy - Revolut X,0.10000000,"$2,000.00",$200.00,$0.18,${at("Feb 3, 2025")}`;
const stake = `BTC,Stake,0.0190,"50,000.00 CHF",950.00 CHF,0.00 CHF,${at("Feb 4, 2025")}`;
const sell = `BTC,Sell,0.0050,"60,000.00 CHF",300.00 CHF,2.97 CHF,${at("Apr 1, 2025")}`;

integration("Revolut crypto export", (database) => {
  const sql = () => database().sql;

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql()));
    for (const r of [fileRoutes(), money(), priceRoutes()]) app.route("/v1", r);
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };

  async function upload(owner: string, bytes: Uint8Array) {
    const who = await asOwner(sql(), owner);
    const [r] = await ingest(sql(), who, "crypto.csv", bytes);
    await parseFile(sql(), r!.id!);
    return r!.id!;
  }
  const count = async (table: string, owner: string) => Number((await sql()`select count(*) as n from ${sql()(table)} where household_id = ${hid(sql(), owner)}`)[0]!.n);

  test("trades and fees in their own currency; francs on read, and unconverted without a rate", async () => {
    const id = await upload("c-one", csv(buyChf, buyUsd, stake, sell));
    const [f] = await sql()`select kind, state from files where id = ${id}`;
    expect({ ...f }).toEqual({ kind: "revolut_crypto_csv", state: "parsed" });
    expect(await count("transactions", "c-one")).toBe(0);
    expect(await count("trades", "c-one")).toBe(3);
    expect(await count("holdings", "c-one")).toBe(0);

    const before = await call("c-one", "GET", "/fees");
    expect(before.json.fees).toEqual([{ year: 2025, kind: "commission", amount: "1287", n: 2 }]);
    expect(before.json.unconverted).toEqual([{ currency: "USD", amount: "18", count: 1 }]);
    const usd = (await call("c-one", "GET", `/files/${id}`)).json.trades.find((t: any) => t.currency === "USD");
    expect(usd).toMatchObject({ total: "-20018", total_chf: null, units: "0.1", price: "2000" });
    // The rate sync learns of the trade's day.
    expect((await sql()`select since::text as since from fx_needs() where currency = 'USD'`)[0]?.since).toBe("2025-02-03");

    await sql()`insert into fx_history (currency, date, rate, published_on, provider) values ('USD', '2025-02-03', 0.9, '2025-02-03', 'ECB')`;
    const after = await call("c-one", "GET", "/fees");
    expect(after.json.fees).toEqual([{ year: 2025, kind: "commission", amount: "1303", n: 3 }]);
    expect(after.json.unconverted).toEqual([]);
    expect(after.json.items.find((i: any) => i.currency === "USD")).toMatchObject({ amount: "18", amountChf: "16" });
    expect((await call("c-one", "GET", `/files/${id}`)).json.trades.find((t: any) => t.currency === "USD").total_chf).toBe("-18016");
  });

  const ledger = async (owner: string) => (await call(owner, "GET", "/fees")).json;
  const tick = async (owner: string, id: string, allTime = true) => {
    await call(owner, "PATCH", `/files/${id}/all-time`, { allTime });
    await parseFile(sql(), id);
  };
  const allTime = async (owner: string, ...rows: string[]) => {
    const id = await upload(owner, csv(...rows));
    await tick(owner, id);
    return id;
  };
  const quantities = async (owner: string) => (await call(owner, "GET", "/prices")).json.positions.map((p: any) => [p.instrument.slice("crypto:".length), p.units]);
  const buyLater = `ADA,Buy,100.0,1.00 CHF,100.00 CHF,1.00 CHF,"Apr 1, 2025, 9:30:00\u202fAM"`;
  const when = (row: string, moment: string) => row.replace(/"[A-Z][a-z]{2} \d.*"$/, `"${moment}"`);

  test("overlapping exports and a reparse add nothing twice", async () => {
    const first = await upload("c-two", csv(buyChf, buyUsd));
    await upload("c-two", csv(buyChf, buyUsd, sell));
    await parseFile(sql(), first);
    expect((await ledger("c-two")).items).toHaveLength(3);
  });

  test("an export in another time zone adds nothing twice; identical trades of one export stay two", async () => {
    await upload("c-tz", csv(buyChf, buyChf));
    expect((await ledger("c-tz")).items).toHaveLength(2);
    // The same two, downloaded where the clock is elsewhere: another hour, another day.
    for (const moment of ["Jan 5, 2025, 11:05:00 PM", "Jan 6, 2025, 2:50:00 AM"]) await upload("c-tz", csv(when(buyChf, moment), when(buyChf, moment)));
    expect((await ledger("c-tz")).items).toHaveLength(2);
    // Another second of the minute is another trade.
    await upload("c-tz", csv(when(buyChf, "Jan 5, 2025, 9:05:01 AM")));
    expect((await ledger("c-tz")).items).toHaveLength(3);
  });

  test("the newest all-time export replaces the holdings wholly, also with the same last day", async () => {
    await allTime("c-new", buyChf, sell);
    await allTime("c-new", buyChf, sell, buyLater);
    expect(await quantities("c-new")).toEqual([["ADA", "100"], ["BTC", "0.015"]]);
    // Ends earlier in the day than the one before: not the newest, though uploaded last.
    await allTime("c-new", sell.replace(",Sell,", ",Buy,"));
    expect(await quantities("c-new")).toEqual([["ADA", "100"], ["BTC", "0.015"]]);
    // Another person's coins with the same last day are not added.
    await allTime("c-same", buyChf, sell);
    await allTime("c-same", buyLater);
    expect(await quantities("c-same")).toEqual([["ADA", "100"]]);
  });

  for (const [how, owner] of [["unticking", "c-untick"], ["deleting", "c-delete"]] as const) {
    test(`${how} an older overlapping export leaves what the newer one holds`, async () => {
      const older = await allTime(owner, buyChf, sell);
      await allTime(owner, buyChf, buyUsd, sell);
      if (how === "unticking") await tick(owner, older, false);
      else expect((await call(owner, "DELETE", `/files/${older}`)).status).toBe(200);
      // No job has run for the newer file: its own rows are enough.
      expect((await ledger(owner)).items).toHaveLength(3);
      expect(await quantities(owner)).toEqual([["BTC", "0.015"], ["ETH", "0.1"]]);
    });
  }

  test("an all-time export gives quantities, valued by an entered price; a negative one is refused", async () => {
    const id = await upload("c-all", csv(buyChf, stake, sell));
    expect((await call("c-all", "PATCH", `/files/${id}/all-time`, { allTime: true })).status).toBe(200);
    await parseFile(sql(), id);
    let prices = (await call("c-all", "GET", "/prices")).json;
    expect(prices).toMatchObject({ total: "0", unpriced: true, incomplete: false });
    expect(prices.positions).toMatchObject([{ instrument: "crypto:BTC", units: "0.015", value: null, price: null }]);
    expect(prices.coins.map((c: any) => c.instrument)).toEqual(["crypto:BTC"]);
    await call("c-all", "POST", "/prices", { instrument: "crypto:BTC", date: "2025-01-01", price: "40000" });
    prices = (await call("c-all", "GET", "/prices")).json;
    expect(prices).toMatchObject({ total: "60000", unpriced: false });

    const short = await upload("c-neg", csv(sell));
    await call("c-neg", "PATCH", `/files/${short}/all-time`, { allTime: true });
    await parseFile(sql(), short);
    expect((await sql()`select state from files where id = ${short}`)[0]!.state).toBe("review");
    expect(await count("trades", "c-neg")).toBe(0);
    expect(await count("holdings", "c-neg")).toBe(0);
  });

  test("the PDF statement's coins and the export's are never added up", async () => {
    const statement = async (owner: string, holder: string, date: string) => {
      const f = await addFile(sql(), owner, `${holder}.pdf`, "revolut_crypto", "application/pdf", `${owner}-${holder}-${date}`);
      await parseFile(sql(), f, async () => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Crypto", x0: 1, y0: 1, x1: 2, y1: 2 }] }, ocr: false }), () =>
        ({
          kind: "evidence", doc: "revolut_crypto", date, account: `Revolut Crypto ${holder}`, fields: {}, boxes: [], trades: [], txns: [], reconciled: true,
          checks: [{ name: "total", ok: true, expected: 1, actual: 1, unit: "count" }],
          holdings: [{ date, isin: "crypto:BTC", name: "Bitcoin", currency: "CHF", units: 0.015, price: 50000, value: 75000 }],
        }) as never);
    };
    const exported = async (owner: string) => {
      const id = await upload(owner, csv(buyChf, sell));
      await call(owner, "PATCH", `/files/${id}/all-time`, { allTime: true });
      await parseFile(sql(), id);
    };
    const held = async (owner: string) => (await call(owner, "GET", "/prices")).json.positions.map((p: any) => [p.account, p.statement_date, p.units]);

    // The export ends 2025-04-01: an older statement gives way, a newer one wins.
    await statement("c-old", "MUSTER ANNA", "2025-03-31");
    await exported("c-old");
    expect(await held("c-old")).toEqual([["Revolut Crypto MUSTER ANNA", "2025-04-01", "0.015"]]);
    await statement("c-old", "MUSTER ANNA", "2025-06-30");
    expect(await held("c-old")).toEqual([["Revolut Crypto MUSTER ANNA", "2025-06-30", "0.015"]]);
    // Two holders: nobody can say whose the export is.
    await statement("c-duo", "MUSTER ANNA", "2025-03-31");
    await statement("c-duo", "MUSTER BEAT", "2025-03-31");
    await exported("c-duo");
    expect((await held("c-duo")).map((h: unknown[]) => h[1])).toEqual(["2025-03-31", "2025-03-31"]);
  });

  test("a newer export keeps the statement's price until a newer one is known", async () => {
    const f = await addFile(sql(), "c-price", "a.pdf", "revolut_crypto", "application/pdf", "c-price");
    await parseFile(sql(), f, async () => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Crypto", x0: 1, y0: 1, x1: 2, y1: 2 }] }, ocr: false }), () =>
      ({
        kind: "evidence", doc: "revolut_crypto", date: "2025-03-31", account: "Revolut Crypto MUSTER ANNA", fields: {}, boxes: [], trades: [], txns: [], reconciled: true,
        checks: [{ name: "total", ok: true, expected: 1, actual: 1, unit: "count" }],
        holdings: [{ date: "2025-03-31", isin: "crypto:BTC", name: "Bitcoin", currency: "CHF", units: 0.015, price: 50000, value: 75000 }],
      }) as never);
    // An old price entered by hand is older than the statement's.
    await call("c-price", "POST", "/prices", { instrument: "crypto:BTC", date: "2025-01-01", price: "40000" });
    await allTime("c-price", buyChf, sell);
    const prices = async () => (await call("c-price", "GET", "/prices")).json;
    expect(await prices()).toMatchObject({ total: "75000", unpriced: false, positions: [{ statement_date: "2025-04-01", price: "50000", date: "2025-03-31", source: "statement", value: "75000" }] });
    await call("c-price", "POST", "/prices", { instrument: "crypto:BTC", date: "2025-03-31", price: "60000" });
    expect(await prices()).toMatchObject({ total: "90000", positions: [{ source: "manual" }] });
  });
});
