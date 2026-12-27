import type { Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { asOwner, integration, ownerMiddleware } from "./int-support";
import { accountRoutes } from "./routes/accounts";
import { bookingRoutes } from "./routes/bookings";
import { fileRoutes } from "./routes/files";
import { fxRoutes } from "./routes/fx";
import { money } from "./routes/money";

// RFC 0012 step 3: every franc total converts, and says what it could not. Synthetic data only.

const make = (sql: Sql) => {
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(sql));
  for (const r of [money(), bookingRoutes(), fileRoutes(), fxRoutes(), accountRoutes()]) app.route("/v1", r);
  return async (who: string, path: string, method = "GET") => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": who } });
    const text = await res.text();
    return { status: res.status, text, json: (res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null) as any };
  };
};

let n = 0;

integration("franc totals with foreign-currency bookings", (database) => {
  const sql = () => database().sql;

  /**
   * One household, one CHF and one EUR account under one number, EUR at 0.9 from 10 March 2025 (so up
   * to the 19th). `x` booked in EUR after the 19th has no rate.
   */
  async function setup() {
    const owner = `tot-${n++}`;
    const { householdId } = await asOwner(sql(), owner);
    const account = async (currency: string) => (await sql()`insert into accounts (household_id, kind, number, currency) values (${householdId}, 'account', ${"CH" + owner}, ${currency}) returning id`)[0]!.id as string;
    const chf = await account("CHF");
    const eur = await account("EUR");
    const [f] = await sql()`insert into files (household_id, sha256, name, mime, size, kind) values (${householdId}, ${owner}, 'x.pdf', 'application/pdf', 1, 'rep') returning id`;
    let k = 0;
    const book = async (date: string, amount: number, currency: "CHF" | "EUR", category: string | null, text = "Kaffee") =>
      (await sql()`insert into transactions (household_id, account_id, file_id, booking_date, amount, currency, text, counterparty, merchant, category_id, dedupe_key)
        values (${householdId}, ${currency === "CHF" ? chf : eur}, ${f!.id}, ${date}, ${amount}, ${currency}, ${text}, ${text}, ${text.toLowerCase()}, ${category}, ${owner + k++}) returning id`)[0]!.id as string;
    const payback = (expense: string, income: string) => sql()`insert into reimbursements (household_id, expense_id, income_id) values (${householdId}, ${expense}, ${income})`;
    await sql()`insert into fx_rates (household_id, currency, as_of, rate) values (${householdId}, 'EUR', '2025-03-10', 0.9)`;
    return { owner, householdId, book, payback };
  }

  async function month() {
    const h = await setup();
    const ids = {
      chf: await h.book("2025-03-11", -10000, "CHF", "food.groceries", "Markt"),
      eur: await h.book("2025-03-12", -5000, "EUR", "food.groceries", "Boulangerie"),
      unrated: await h.book("2025-03-25", -2000, "EUR", "food.groceries", "Kiosk Nice"),
      salary: await h.book("2025-03-11", 500000, "CHF", "income.salary", "Lohn"),
      // A franc dinner paid back in euros that have no rate: netted as one, so left out as one.
      dinner: await h.book("2025-03-13", -8000, "CHF", "food.restaurants", "Pizzeria Roma"),
      back: await h.book("2025-03-26", 3000, "EUR", null, "MUSTER ANNA"),
      // A euro dinner paid back in francs: converted, then netted.
      paris: await h.book("2025-03-14", -10000, "EUR", "food.restaurants", "Bistro"),
      parisBack: await h.book("2025-03-15", 4000, "CHF", null, "MUSTER BEA"),
    };
    await h.payback(ids.dinner, ids.back);
    await h.payback(ids.paris, ids.parisBack);
    return { ...h, ids };
  }
  const left = [
    { currency: "CHF", amount: "-8000", count: 1 },
    { currency: "EUR", amount: "1000", count: 2 },
  ];

  test("spending, merchants, insights and counts are in francs and name what is left out", async () => {
    const h = await month();
    const call = make(sql());
    const s = (await call(h.owner, "/spending?from=2025-03&to=2025-03")).json;
    expect(Object.fromEntries(s.rows.map((r: any) => [r.category, r.amount]))).toEqual({ "food.groceries": "-14500", "food.restaurants": "-5000", "income.salary": "500000" });
    expect(s.merchants.map((m: any) => [m.merchant, m.spent])).toEqual([["markt", "10000"], ["bistro", "5000"], ["boulangerie", "4500"]]);
    expect(s.unconverted).toEqual(left);
    expect(s.missing).toEqual([
      { month: "2025-03", category: "food.groceries", currency: "EUR", amount: "-2000", count: 1 },
      { month: "2025-03", category: "food.restaurants", currency: "CHF", amount: "-8000", count: 1 },
      { month: "2025-03", category: "food.restaurants", currency: "EUR", amount: "3000", count: 1 },
    ]);
    const i = (await call(h.owner, "/insights?month=2025-03")).json;
    expect(i.facts.find((f: any) => f.id === "spend.total").numbers).toEqual(["195.00"]);
    expect(i.unconverted).toEqual(left);
    expect((await call(h.owner, "/booking-counts?month=2025-03")).json).toMatchObject({ all: 4, expense: 3, income: 1 });
  });

  test("the monthly summary nets the same way and keeps a month that has only unrated bookings", async () => {
    const h = await month();
    await h.book("2025-05-05", -700, "EUR", "food.groceries");
    const r = (await make(sql())(h.owner, "/summary/monthly")).json;
    expect(r.months).toEqual([
      { month: "2025-03", income: "500000", spending: "19500", saved: null },
      { month: "2025-05", income: null, spending: "0", saved: null },
    ]);
    expect(r.unconverted).toEqual([
      { currency: "CHF", amount: "-8000", count: 1 },
      { currency: "EUR", amount: "300", count: 3 },
    ]);
  });

  test("a booking a receipt splits over categories is counted once in what is left out", async () => {
    const h = await setup();
    const id = await h.book("2025-03-25", -3000, "EUR", "food.groceries");
    const [f] = await sql()`insert into files (household_id, sha256, name, mime, size, kind) values (${h.householdId}, ${"r-" + h.owner}, 'r.jpg', 'image/jpeg', 1, 'receipt') returning id`;
    const items = [{ name: "Brot", amount: 1000, categoryId: "food.groceries" }, { name: "Seife", amount: 2000, categoryId: "health.pharmacy" }];
    await sql()`insert into receipts (household_id, file_id, transaction_id, status, currency, total, items, provider, model, prompt_version) values (${h.householdId}, ${f!.id}, ${id}, 'applied', 'EUR', 3000, ${sql().json(items)}, 'p', 'm', 'v')`;
    const call = make(sql());
    const s = (await call(h.owner, "/spending?from=2025-03&to=2025-03")).json;
    expect(s.missing.map((m: any) => [m.category, m.amount])).toEqual([["food.groceries", "-1000"], ["health.pharmacy", "-2000"]]);
    const once = [{ currency: "EUR", amount: "-3000", count: 1 }];
    expect(s.unconverted).toEqual(once);
    expect(s.missing.reduce((a: number, m: any) => a + m.count, 0)).toBe(1); // what the web adds up
    expect((await call(h.owner, "/insights?month=2025-03")).json.unconverted).toEqual(once);
  });

  test("the monthly summary's left out is what its figures omit", async () => {
    const h = await setup();
    // A euro expense without a rate, paid back in francs: neither is in a figure.
    const dear = await h.book("2025-03-25", -10000, "EUR", "food.restaurants");
    await h.payback(dear, await h.book("2025-03-26", 4000, "CHF", null));
    // A saving counts whatever was paid back to it: the unrated payback never was in a figure.
    const saving = await h.book("2025-03-11", -5000, "CHF", "savings.funds");
    await h.payback(saving, await h.book("2025-03-27", 1000, "EUR", null));
    // Neither would a move between one's own accounts be, with or without a rate.
    await h.book("2025-03-25", -700, "EUR", "transfer.own");
    const r = (await make(sql())(h.owner, "/summary/monthly")).json;
    expect(r.months).toEqual([{ month: "2025-03", income: null, spending: "0", saved: "5000" }]);
    expect(r.unconverted).toEqual([
      { currency: "CHF", amount: "4000", count: 1 },
      { currency: "EUR", amount: "-10000", count: 1 },
    ]);
  });

  test("the booking list shows its own currency, totals in francs, filters and sorts by the franc value", async () => {
    const h = await month();
    const call = make(sql());
    const r = (await call(h.owner, "/bookings?month=2025-03&sort=amount:asc")).json;
    expect(r.rows.map((x: any) => [x.counterparty, x.amount, x.currency, x.amount_chf])).toEqual([
      ["Markt", "-10000", "CHF", "-10000"],
      ["Bistro", "-10000", "EUR", "-9000"],
      ["Pizzeria Roma", "-8000", "CHF", "-8000"],
      ["Boulangerie", "-5000", "EUR", "-4500"],
      ["MUSTER BEA", "4000", "CHF", "4000"],
      ["Lohn", "500000", "CHF", "500000"],
      expect.arrayContaining(["EUR", null]),
      expect.arrayContaining(["EUR", null]),
    ]);
    expect((await call(h.owner, "/bookings?month=2025-03&sort=amount:desc")).json.rows.slice(-2).map((x: any) => x.amount_chf)).toEqual([null, null]);
    expect([r.in, r.out]).toEqual(["504000", "31500"]);
    expect(r.unconverted).toEqual([{ currency: "EUR", amount: "1000", count: 2 }]);
    expect(r.days["2025-03-12"]).toBe("-4500");
    expect(r.unconvertedDays.sort()).toEqual(["2025-03-25", "2025-03-26"]);
    expect(r.accounts.map((a: any) => a.currency)).toEqual(["CHF", "EUR"]);
    const found = async (q: string) => (await call(h.owner, `/bookings?month=2025-03&${q}`)).json.rows.map((x: any) => x.counterparty).sort();
    expect(await found("min=4400&max=4600")).toEqual(["Boulangerie"]);
    expect(await found("max=2500")).toEqual([]); // unrated rows match no range
    expect(await found("q=%3C46")).toEqual(["Boulangerie", "MUSTER BEA"]);
    expect((await call(h.owner, "/accounts")).json.accounts.map((a: any) => a.currency)).toEqual(["CHF", "EUR"]);

    const csv = (await call(h.owner, "/bookings/export?month=2025-03")).text;
    expect(csv.split("\r\n")[0]).toBe("﻿Date,Name,Text,Category,Account,Amount,Currency,Amount CHF");
    expect(csv).toContain('"-50.00","EUR","-45.00"');
    expect(csv).toContain('"-20.00","EUR",""');
    expect(csv).toContain('"-100.00","CHF","-100.00"');
  });

  test("a booking's paybacks: the share in its own currency or francs, candidates compared likewise", async () => {
    const h = await month();
    const call = make(sql());
    const detail = async (id: string) => (await call(h.owner, `/transactions/${id}`)).json;
    expect((await detail(h.ids.paris)).share).toEqual({ currency: "CHF", amount: "-5000" });
    expect((await detail(h.ids.dinner)).share).toBeNull();
    expect((await detail(h.ids.eur)).transaction).toMatchObject({ currency: "EUR", amount: "-5000", amount_chf: "-4500" });
    const dear = await h.book("2025-03-12", 5200, "CHF", null, "more than 45.00 francs");
    const fits = await h.book("2025-03-13", 4400, "CHF", null, "fits in francs");
    const euros = await h.book("2025-03-14", 5000, "EUR", null, "fits in euros");
    const offered = (await detail(h.ids.eur)).candidates.map((c: any) => c.id);
    expect(offered).toContain(fits);
    expect(offered).toContain(euros);
    expect(offered).not.toContain(dear);
    expect((await call(h.owner, "/review")).json.transactions.find((t: any) => t.id === euros)).toMatchObject({ currency: "EUR", amount_chf: "4500" });
  });

  test("a franc-only household's totals are unchanged and leave nothing out", async () => {
    const h = await setup();
    await h.book("2025-03-11", -10000, "CHF", "food.groceries", "Markt");
    const call = make(sql());
    for (const path of ["/spending?from=2025-03&to=2025-03", "/insights?month=2025-03", "/summary/monthly", "/bookings?month=2025-03"]) expect((await call(h.owner, path)).json.unconverted).toEqual([]);
  });

  test("balances stay in their currency; the total converts each at its day's rate and names what it left out", async () => {
    const h = await setup();
    await h.book("2025-03-11", -10000, "CHF", null);
    await h.book("2025-03-12", -5000, "EUR", null);
    const [file] = await sql()`select id from files where household_id = ${h.householdId}`;
    for (const a of await sql()`select id, currency from accounts where household_id = ${h.householdId}`) {
      const [opening, closing] = a.currency === "CHF" ? [100000, 90000] : [20000, 15000];
      await sql()`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled) values (${h.householdId}, ${a.id}, ${file!.id}, '2025-03-01', '2025-03-31', ${opening}, ${closing}, true)`;
    }
    const call = make(sql());
    const daily = async () => (await call(h.owner, "/bookings/balance?month=2025-03")).json;
    const own = (r: any) => r.each.map((a: any) => [a.currency, a.balance, a.chf]).sort();

    // The one rate covers the 10th to the 19th: the EUR account is in no day of the month.
    const partial = await daily();
    expect(partial.days.length).toBe(31);
    expect([partial.days[0].balance, partial.days.at(-1).balance]).toEqual(["100000", "90000"]);
    expect(own(partial)).toEqual([["CHF", "90000", "90000"], ["EUR", "15000", null]]);
    expect(partial.unrated.length).toBe(1);
    expect(partial.unconverted).toEqual([{ currency: "EUR", amount: "15000", count: 1 }]);
    const unrated = (await call(h.owner, "/balances")).json;
    expect(unrated.balances.map((b: any) => [b.closing, b.chf]).sort()).toEqual([["15000", null], ["90000", "90000"]]);

    for (const [day, rate] of [["2025-03-01", "1"], ["2025-03-20", "0.8"], ["2025-03-28", "0.90005"]])
      await sql()`insert into fx_rates (household_id, currency, as_of, rate) values (${h.householdId}, 'EUR', ${day!}, ${rate!})`;
    const whole = await daily();
    const on = (d: string) => whole.days.find((x: any) => x.day === d).balance;
    // 200.00 at 1, then 200.00 and 150.00 at 0.9; a balance is converted as one figure, half away from zero.
    expect([on("2025-03-01"), on("2025-03-11"), on("2025-03-12"), on("2025-03-20"), on("2025-03-31")]).toEqual(["120000", "108000", "103500", "102000", "103501"]);
    expect([whole.unrated, whole.unconverted]).toEqual([[], []]);
    const month = (await call(h.owner, "/balances")).json;
    expect(month.balances.map((b: any) => [b.closing, b.chf]).sort()).toEqual([["15000", "13501"], ["90000", "90000"]]);
    expect(month.accounts.map((a: any) => a.currency).sort()).toEqual(["CHF", "EUR"]);
  });

  test("an empty foreign account needs no rate and is not named as left out", async () => {
    const h = await setup();
    const [file] = await sql()`select id from files where household_id = ${h.householdId}`;
    for (const a of await sql()`select id, currency from accounts where household_id = ${h.householdId}`) {
      const amount = a.currency === "CHF" ? 100000 : 0;
      await sql()`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled) values (${h.householdId}, ${a.id}, ${file!.id}, '2025-05-01', '2025-05-31', ${amount}, ${amount}, true)`;
    }
    const call = make(sql());
    const daily = (await call(h.owner, "/bookings/balance?month=2025-05")).json;
    expect([daily.unrated, daily.unconverted, daily.days.length]).toEqual([[], [], 31]);
    expect(daily.each.map((a: any) => [a.currency, a.chf]).sort()).toEqual([["CHF", "100000"], ["EUR", "0"]]);
    expect((await call(h.owner, "/balances")).json.balances.map((b: any) => b.chf).sort()).toEqual(["0", "100000"]);
  });

  test("the rates page is told the last sync error, as a code, when there is foreign money", async () => {
    const h = await month();
    await asOwner(sql(), "tot-chf");
    const call = make(sql());
    const state = async (who: string) => (await call(who, "/fx/rates")).json.sync;
    expect(await state(h.owner)).toEqual({ enabled: true, problem: null });
    await sql()`insert into jobs (kind, payload, requires, status, attempts, error) values ('fx-sync', '{}'::jsonb, 'cpu', 'failed', 5, 'exchange rates: the source answered HTTP 503')`;
    expect(await state(h.owner)).toEqual({ enabled: true, problem: "rates_unavailable" });
    // A newer run that has not been tried yet says nothing new.
    await sql()`insert into jobs (kind, payload, requires) values ('fx-sync', '{}'::jsonb, 'cpu')`;
    expect((await state(h.owner)).problem).toBe("rates_unavailable");
    expect((await state("tot-chf")).problem).toBeNull();
    await sql()`delete from jobs where kind = 'fx-sync'`;
  });
});
