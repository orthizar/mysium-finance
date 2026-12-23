import type { Sql } from "@finance/core";
import { expect, test } from "bun:test";

import { addFile, asOwner, hid, integration, routes, categoriseHousehold } from "./int-support";

// Characterisation of every route and statement in routes/money.ts and categorise-job.ts, on a real
// database, so a change of how the SQL is written must not change a byte of what comes back.
// Synthetic data only.

/** Stable JSON: uuids by first appearance, generated timestamps masked (midnight dates stay). */
function stable(value: unknown): unknown {
  const seen = new Map<string, string>();
  const text = JSON.stringify(value)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => {
      if (!seen.has(u)) seen.set(u, `<id${seen.size + 1}>`);
      return seen.get(u)!;
    })
    .replace(/\d{4}-\d\d-\d\dT(?!00:00:00\.000Z)\d\d:\d\d:\d\d\.\d+Z/g, "<ts>");
  return JSON.parse(text);
}

async function world(sql: Sql, owner: string) {
  const file = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", `char-${owner}`);
  const [acct] = await sql`insert into accounts (household_id, kind, number) values (${hid(sql, owner)}, 'account', ${"CH00" + owner}) returning id`;
  const a = acct!.id as string;
  const ids: Record<string, string> = {};
  let n = 0;
  const add = async (key: string, date: string, amount: number, category: string | null, text: string, extra: { source?: string; counterparty?: string; merchant?: string } = {}) => {
    const [t] = await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, category_id, category_source, counterparty, merchant, dedupe_key)
                          values (${hid(sql, owner)}, ${a}, ${file}, ${date}, ${amount}, ${text}, ${category}, ${extra.source ?? null}, ${extra.counterparty ?? null}, ${extra.merchant ?? null}, ${`k${n++}`}) returning id`;
    ids[key] = t!.id as string;
  };
  for (const d of ["2024-12-05", "2025-01-05", "2025-02-05"]) await add(`g${d}`, d, -3000, "food.groceries", "Pizzeria Roma", { merchant: "pizzeria roma", counterparty: "Pizzeria Roma" });
  await add("expense", "2025-03-10", -10000, "food.groceries", "Pizzeria Roma", { merchant: "pizzeria roma", counterparty: "Pizzeria Roma", source: "rule" });
  await add("payback", "2025-03-20", 4000, "income.refunds", "MUSTER ANNA");
  await add("other", "2025-03-22", 2500, "income.refunds", "Refund");
  await add("unc1", "2025-03-25", -1234, "other.uncategorised", "Kiosk Nord", { counterparty: "Kiosk Nord" });
  await add("unc2", "2025-03-26", -555, null, "Kiosk Süd");
  await add("big", "2025-03-27", -5_000_000_001, "housing.rent", "Big rent");
  await add("salary", "2025-03-28", 700000, "income.salary", "Lohn");
  return { ids, file, acct: a };
}

integration("money routes characterisation", (db) => {
  test("static and read routes", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "char-a";
    const { ids } = await world(sql, owner);
    await sql`insert into settings (household_id, key, value) values (${hid(sql, owner)}, 'classifier_eval', ${sql.json({ holdout: 3, applied: 2, precision: 0.5 } as never)})`;
    await sql`insert into budgets (household_id, category_id, monthly_limit) values (${hid(sql, owner)}, 'food.groceries', 40000)`;
    await sql`insert into goals (household_id, name, target, saved, due) values (${hid(sql, owner)}, 'Ferien', 500000, 1000, '2026-06-30'), (${hid(sql, owner)}, 'Velo', 90000, 0, null)`;
    await sql`insert into rules (household_id, field, pattern, category_id) values (${hid(sql, owner)}, 'merchant', 'pizzeria roma', 'food.groceries')`;
    await call(owner, "POST", `/transactions/${ids.expense}/reimbursements`, { incomeId: ids.payback });

    const out: Record<string, unknown> = {};
    for (const p of ["/categories", "/review", "/rules", "/spending?from=2024-12&to=2025-03", "/fees", "/insights?month=2025-03", "/budgets", "/goals", `/transactions/${ids.expense}`, `/transactions/${ids.unc1}`, `/transactions/${ids.payback}`, "/transactions/00000000-0000-0000-0000-000000000000"]) {
      const r = await call(owner, "GET", p);
      out[p] = { status: r.status, json: p === "/categories" ? { n: r.json.categories?.length } : r.json };
    }
    out["other owner review"] = (await call("char-empty", "GET", "/review")).json;
    out["other owner spending"] = (await call("char-empty", "GET", "/spending?from=2024-12&to=2025-03")).json;
    out["bad month"] = await call(owner, "GET", "/insights?month=2025-13");
    expect(stable(out)).toMatchSnapshot();
  });

  test("writes: category, rules, budgets, goals, reimbursements, recategorise", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "char-b";
    const { ids } = await world(sql, owner);
    const out: Record<string, unknown> = {};
    const q = async (label: string, method: string, path: string, body?: unknown) => {
      out[label] = await call(owner, method, path, body);
    };
    await q("cat bad", "POST", `/transactions/${ids.unc1}/category`, { category: "nope" });
    await q("cat missing", "POST", `/transactions/00000000-0000-0000-0000-000000000000/category`, { category: "food.groceries" });
    await q("cat plain", "POST", `/transactions/${ids.unc2}/category`, { category: "food.groceries" });
    await q("cat similar", "POST", `/transactions/${ids.unc1}/category`, { category: "food.groceries", similar: true });
    await q("cat similar again", "POST", `/transactions/${ids.unc1}/category`, { category: "food.restaurants", similar: true });
    out["foreign cat"] = await call("char-x", "POST", `/transactions/${ids.unc1}/category`, { category: "food.groceries" });
    out["rules"] = (await call(owner, "GET", "/rules")).json;
    const ruleId = (await sql`select id from rules where household_id = ${hid(sql, owner)}`)[0]!.id as string;
    await q("rule delete", "DELETE", `/rules/${ruleId}`);
    out["rules after"] = (await call(owner, "GET", "/rules")).json;
    out["rows"] = await sql`select category_id, category_source, category_confidence from transactions where id in ${sql([ids.unc1!, ids.unc2!])} order by booking_date`;
    out["jobs"] = await sql`select requires, status, payload - 'householdId' as payload, payload->>'householdId' = h.id::text as for_household from jobs j join households h on h.id = j.household_id where h.legacy_owner = ${owner} and payload->>'householdId' = h.id::text`;

    await q("budget bad", "PUT", "/budgets/nope", { limit: 100 });
    await q("budget set", "PUT", "/budgets/food.groceries", { limit: 12345.6 });
    await q("budget upsert", "PUT", "/budgets/food.groceries", { limit: 500 });
    out["budgets"] = (await call(owner, "GET", "/budgets")).json;
    await q("budget delete", "PUT", "/budgets/food.groceries", { limit: null });
    out["budgets after"] = (await call(owner, "GET", "/budgets")).json;

    await q("goal bad", "POST", "/goals", { name: "", target: 5 });
    await q("goal add", "POST", "/goals", { name: "Ferien", target: 1000.4, saved: 10.6, due: "2026-06-30" });
    await q("goal add 2", "POST", "/goals", { name: "x".repeat(100), target: 5 });
    const goals = (await call(owner, "GET", "/goals")).json.goals as { id: string }[];
    await q("goal patch", "PATCH", `/goals/${goals[0]!.id}`, { saved: 77.5 });
    await q("goal delete", "DELETE", `/goals/${goals[1]!.id}`);
    out["goals"] = (await call(owner, "GET", "/goals")).json;

    await q("reimb invalid", "POST", `/transactions/${ids.payback}/reimbursements`, { incomeId: ids.expense });
    await q("reimb foreign", "POST", `/transactions/${ids.expense}/reimbursements`, { incomeId: "00000000-0000-0000-0000-000000000000" });
    await q("reimb link", "POST", `/transactions/${ids.expense}/reimbursements`, { incomeId: ids.payback });
    await q("reimb again", "POST", `/transactions/${ids.expense}/reimbursements`, { incomeId: ids.payback });
    out["reimb rows"] = await sql`select count(*)::int as n from reimbursements where household_id = ${hid(sql, owner)}`;
    out["detail"] = (await call(owner, "GET", `/transactions/${ids.expense}`)).json;
    await q("reimb unlink", "DELETE", `/reimbursements/${ids.payback}`);
    out["reimb rows after"] = await sql`select count(*)::int as n from reimbursements where household_id = ${hid(sql, owner)}`;
    await q("recategorise", "POST", "/recategorise");
    expect(stable(out)).toMatchSnapshot();
  });

  test("categoriseHousehold: labels, user labels kept, evaluation stored, household scoped", async () => {
    const { sql } = db();
    const owner = "char-c";
    const { ids } = await world(sql, owner);
    await world(sql, "char-c2");
    await sql`insert into rules (household_id, field, pattern, category_id) values (${hid(sql, owner)}, 'merchant', 'kiosk nord', 'food.restaurants')`;
    await sql`update transactions set category_id = 'food.restaurants', category_source = 'user', category_confidence = 1 where id = ${ids.unc2!}`;
    // A second category: with only one the classifier abstains, and the model layer would go untested.
    await sql`update transactions set category_id = 'income.salary', category_source = 'user', category_confidence = 1 where household_id = ${hid(sql, owner)} and text = 'Lohn'`;
    await sql`update transactions set category_id = 'food.restaurants', category_source = 'user', category_confidence = 1 where id = (select id from transactions where household_id = ${hid(sql, owner)} and text = 'Pizzeria Roma' order by booking_date limit 1)`;
    await sql`insert into settings (household_id, key, value) values (${hid(sql, owner)}, 'auto_threshold', '0.9'::jsonb), (${hid(sql, owner)}, 'own_names', ${sql.json(["Muster Anna"] as never)})`;
    const res = await categoriseHousehold(sql, (await asOwner(sql, owner)).householdId);
    const rows = await sql`select text, counterparty, merchant, category_id, category_source, category_confidence from transactions where household_id = ${hid(sql, owner)} order by booking_date, text`;
    const [ev] = await sql`select value from settings where household_id = ${hid(sql, owner)} and key = 'classifier_eval'`;
    const untouched = await sql`select count(*)::int as n from transactions where household_id = ${hid(sql, 'char-c2')} and category_source is not null`;
    const again = await categoriseHousehold(sql, (await asOwner(sql, owner)).householdId);
    const rows2 = await sql`select text, category_id, category_source from transactions where household_id = ${hid(sql, owner)} order by booking_date, text`;
    expect(stable({ res, rows, ev, untouched, again, rows2 })).toMatchSnapshot();
  });
});
