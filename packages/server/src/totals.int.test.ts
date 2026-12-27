/// <reference lib="es2023.array" />
import { Hono } from "hono";
import { expect, test } from "bun:test";

import { addFile, asOwner, integration, ownerMiddleware } from "./int-support";
import type { Env } from "./identity";
import { bookingRoutes } from "./routes/bookings";
import { fileRoutes } from "./routes/files";
import { money } from "./routes/money";
import { balanceSeries, factsWithEvidence, type Balance, type Fact } from "../../web/src/lib/insights";
import { monthSummary } from "../../web/src/lib/overview";
import { againstUsual, incomeParts, ledger, type BookingCounts, type Cat, type SpendRow } from "../../web/src/lib/usual";

// One household's March 2026, every figure computed by hand, read through the routes and the web's
// own arithmetic. Synthetic data only; amounts are integer Rappen.

integration("every total of one month agrees with the hand arithmetic", (db) => {
  test("Overview, Insights, Transactions, CSV and balances", async () => {
    const { sql } = db();
    const owner = "totals";
    const me = await asOwner(sql, owner);
    const hh = me.householdId;
    const [other] = await sql`insert into users (username) values ('totals-other') returning id`;
    await sql`insert into memberships (household_id, user_id, role) values (${hh}, ${other!.id}, 'member')`;
    const file = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "totals");

    const account = async (number: string, kind = "account", privateTo: string | null = null) =>
      (await sql`insert into accounts (household_id, kind, number, private_to) values (${hh}, ${kind}, ${number}, ${privateTo}) returning id`)[0]!.id as string;
    const a = await account("CH00TOTALSA");
    const b = await account("CH00TOTALSB");
    const card = await account("0000CARD", "card");
    const hidden = await account("CH00TOTALSX", "account", other!.id as string);

    let n = 0;
    const add = async (acct: string, date: string, amount: number, category: string | null, merchant: string, privateTo: string | null = null) =>
      (await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, category_id, merchant, counterparty, dedupe_key, private_to)
                 values (${hh}, ${acct}, ${file}, ${date}, ${amount}, ${merchant}, ${category}, ${merchant}, ${merchant}, ${`t${n++}`}, ${privateTo}) returning id`)[0]!.id as string;

    // Baseline: Dec 100.00, Jan 200.00, Feb 300.00 of groceries; the Feb one on the last day.
    await add(card, "2025-12-31", -10000, "food.groceries", "coop");
    await add(card, "2026-01-01", -20000, "food.groceries", "coop");
    await add(card, "2026-02-28", -30000, "food.groceries", "coop");
    await add(card, "2026-04-01", -99900, "food.groceries", "coop");

    await add(a, "2026-03-01", 600000, "income.salary", "muster ag");
    const rent = await add(a, "2026-03-01", -200000, "housing.rent", "vermieter");
    const flatmate = await add(a, "2026-03-05", 100000, "income.received", "muster anna");
    await add(card, "2026-03-07", -30000, "food.groceries", "coop");
    await add(card, "2026-03-09", 5000, "food.groceries", "coop"); // refund
    const dinner = await add(a, "2026-03-10", -12000, "food.restaurants", "pizzeria roma");
    const p1 = await add(a, "2026-03-11", 4000, "income.received", "friend one");
    const p2 = await add(b, "2026-04-02", 3000, "income.received", "friend two"); // paid back next month
    await add(a, "2026-03-12", -50000, "transfer.own", "own b");
    await add(b, "2026-03-12", 50000, "transfer.own", "own a");
    await add(a, "2026-03-13", -25000, "transfer.card", "card");
    await add(card, "2026-03-13", 25000, "transfer.card", "payment");
    await add(a, "2026-03-14", -60000, "savings.pillar3a", "3a");
    const split = await add(a, "2026-03-15", -10000, "food.groceries", "migros");
    await add(a, "2026-03-16", -2500, null, "kiosk");
    await add(a, "2026-03-31", 1000, "other.uncategorised", "unknown");
    await add(hidden, "2026-03-20", -7777, "food.groceries", "secret", other!.id as string);
    await add(hidden, "2026-03-21", 8888, "income.other", "secret", other!.id as string);

    for (const [expense, income] of [[rent, flatmate], [dinner, p1], [dinner, p2]] as const)
      await sql`insert into reimbursements (household_id, expense_id, income_id) values (${hh}, ${expense}, ${income})`;

    const receipt = await addFile(sql, owner, "bon.jpg", "receipt", "image/jpeg", "totals-bon");
    await sql`insert into receipts (household_id, file_id, account_id, transaction_id, status, total, items, provider, model, prompt_version)
              values (${hh}, ${receipt}, ${a}, ${split}, 'applied', 10000, ${sql.json([{ name: "a", amount: 7000, categoryId: "food.groceries" }, { name: "b", amount: 3000, categoryId: "shopping.general" }])}, 'manual', 'manual', 'v')`;

    // Balances: both bank accounts end March; the private account and the card never count.
    for (const [acct, closing, priv] of [[a, 500000, null], [b, 250000, null], [hidden, 111111, other!.id], [card, -5000, null]] as const)
      await sql`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled, private_to)
                values (${hh}, ${acct}, ${file}, '2026-03-01', '2026-03-31', ${closing}, ${closing}, true, ${priv})`;

    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql));
    app.route("/v1", money());
    app.route("/v1", bookingRoutes());
    app.route("/v1", fileRoutes());
    const raw = async (path: string) => app.request(`/v1${path}`, { headers: { "x-owner": owner } });
    const get = async <T>(path: string) => (await raw(path)).json() as Promise<T>;

    const { categories: cats } = await get<{ categories: Cat[] }>("/categories");
    const { rows } = await get<{ rows: SpendRow[] }>("/spending?from=2025-12&to=2026-03");
    const counts = await get<BookingCounts>("/booking-counts?month=2026-03");
    const { months } = await get<{ months: { month: string; uncategorised: number }[] }>("/bookings/months");
    const have = months.map((m) => m.month);

    // Rent 2000 - 1000; groceries 300 - 50 + 70 of the receipt; dinner 120 - 40 - 30; shopping 30; kiosk 25.
    const SPENT = 100000 + 32000 + 5000 + 3000 + 2500;
    const s = monthSummary(rows, cats, "2026-03", "2026-04-15", have, counts);
    expect(s.spent).toBe(SPENT);
    expect(s.income).toBe(600000);
    expect(s.usual).toBe(20000);
    expect(s.uncategorised).toBe(2500);
    expect(Object.fromEntries(s.groups.filter((g) => g.spent).map((g) => [g.id, g.spent]))).toEqual({ housing: 100000, food: 37000, shopping: 3000, other: 2500 });

    const ring = incomeParts(ledger(rows, cats), "2026-03");
    expect(ring.total).toBe(600000);
    expect(ring.parts.find((p) => p.label === "Saved")!.amount).toBe(600000 - SPENT);

    const facts = await get<{ facts: Fact[] }>("/insights?month=2026-03");
    const l = ledger(rows, cats);
    const evidence = factsWithEvidence(facts.facts, againstUsual(l, cats, "2026-03", s.base), s.base, counts, "2026-03", "2026-04-15");
    const statements = evidence.map((e) => e.statement).join(" | ").replace(/\s/g, " ");
    expect(statements).toContain("CHF 1'225.00"); // above the usual 200.00
    expect(statements).toContain("CHF 6'000.00; kept CHF 4'575.00");

    // Expense bookings: rent, groceries, refund, dinner, split (once), kiosk. Income: salary.
    expect(counts.expense).toBe(6);
    expect(counts.all).toBe(7);

    // Top merchants are the same money as the categories: netted of paybacks, refunds and the split.
    const { merchants } = await get<{ merchants: { merchant: string; category: string; spent: string; n: number }[] }>("/spending?from=2026-03&to=2026-03");
    // The refund at coop is money back, not a second visit. The kiosk booking has no category yet
    // and is listed as uncategorised, which is where the categories count it.
    expect(merchants.map((m) => [m.merchant, m.category, m.spent, m.n])).toEqual([
      ["vermieter", "housing.rent", "100000", 1],
      ["coop", "food.groceries", "25000", 1],
      ["migros", "food.groceries", "7000", 1],
      ["pizzeria roma", "food.restaurants", "5000", 1],
      ["migros", "shopping.general", "3000", 1],
      ["kiosk", "other.uncategorised", "2500", 1],
    ]);

    // Transactions counts money as booked, transfers included; the CSV holds the same rows.
    const page = await get<{ total: number; in: string; out: string; days: Record<string, string> }>("/bookings?month=2026-03&size=100");
    const moneyIn = 600000 + 100000 + 5000 + 4000 + 50000 + 25000 + 1000;
    const moneyOut = 200000 + 30000 + 12000 + 50000 + 25000 + 60000 + 10000 + 2500;
    expect([page.total, page.in, page.out]).toEqual([15, String(moneyIn), String(moneyOut)]);
    expect(Object.values(page.days).reduce((x, y) => x + Number(y), 0)).toBe(moneyIn - moneyOut);
    const csv = (await (await raw("/bookings/export?month=2026-03")).text()).trim().split("\r\n").slice(1);
    expect(csv.length).toBe(15);
    expect(csv.reduce((x, line) => x + Math.round(Number(/"(-?[\d.]+)"$/.exec(line)![1]) * 100), 0)).toBe(moneyIn - moneyOut);

    // "Based on 1 booking in Shopping" opens a list that holds it, split by its receipt or not.
    for (const category of ["shopping", "shopping.general"]) {
      const shop = await get<{ rows: { id: string }[] }>(`/bookings?month=2026-03&category=${category}`);
      expect(shop.rows.map((r) => r.id)).toEqual([split]);
      expect((await get<{ ids: string[] }>(`/bookings/ids?month=2026-03&category=${category}`)).ids).toEqual([split]);
    }

    // A booking split entirely away from its own category is no longer listed under it.
    await sql`update receipts set items = ${sql.json([{ name: "b", amount: 10000, categoryId: "shopping.general" }])} where transaction_id = ${split}`;
    const under = async (category: string) => (await get<{ ids: string[] }>(`/bookings/ids?month=2026-03&category=${category}`)).ids;
    expect(await under("food")).not.toContain(split);
    expect(await under("shopping")).toEqual([split]);

    // The monthly summary agrees on income and spending.
    const summary = await get<{ months: { month: string; income: string; spending: string; saved: string }[] }>("/summary/monthly");
    const march = summary.months.find((m) => m.month === "2026-03")!;
    expect([march.income, march.spending, march.saved]).toEqual(["600000", String(SPENT), "60000"]);

    const { balances } = await get<{ balances: Balance[] }>("/balances");
    expect(balanceSeries(balances, "2026-03").series.at(-1)).toEqual({ month: "2026-03", value: 750000 });
    const daily = await get<{ days: { day: string; balance: string }[] }>("/bookings/balance?month=2026-03");
    expect(daily.days.length).toBe(0); // the invented statements do not add up to their bookings: nothing is drawn
  });
});
