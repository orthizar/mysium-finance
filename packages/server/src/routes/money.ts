import { CATEGORIES, computeAggregates, jobs, merchantKey, VALID, type Sql } from "@finance/core";
import { Hono } from "hono";
import { totalFees } from "../fee-key";
import { insightsWindow, lastCompleteMonth, toMonthCategories } from "./insights-rows";

type Env = { Variables: { owner: string } };

/** Categories, rules, the review inbox, budgets, goals, reimbursements and the spending views. */
export function money(sql: Sql) {
  const app = new Hono<Env>();
  const recategorise = (owner: string) => jobs.enqueue(sql, "categorise", { owner });

  /** The `net` CTE shared by /spending and /insights: reimbursement income rows are dropped and netted against their expenses. */
  const netSpending = (owner: string, from: string, to: string) => sql`net as (
    select t.id, t.booking_date, t.category_id, t.merchant,
      t.amount + coalesce((select sum(i.amount) from reimbursements r join transactions i on i.id = r.income_id where r.expense_id = t.id), 0) as amount
    from transactions t
    where t.owner = ${owner} and t.id not in (select income_id from reimbursements where owner = ${owner})
      and to_char(t.booking_date, 'YYYY-MM') between ${from} and ${to}
  )`;

  app.get("/categories", (c) => c.json({ categories: CATEGORIES }));

  app.get("/review", async (c) => {
    const rows = await sql`
      select id, booking_date, amount, text, counterparty, merchant, category_hint, category_id, category_source, category_confidence
      from transactions where owner = ${c.get("owner")} and (category_id = 'other.uncategorised' or category_id is null)
      order by booking_date desc limit 200`;
    const [{ n }] = await sql`select count(*)::int as n from transactions where owner = ${c.get("owner")} and (category_id = 'other.uncategorised' or category_id is null)`;
    const [ev] = await sql`select value from settings where owner = ${c.get("owner")} and key = 'classifier_eval'`;
    return c.json({ transactions: rows, total: n, evaluation: ev?.value ?? null });
  });

  /** Set a booking's category; `similar: true` also creates a merchant rule and re-runs the rest. */
  app.post("/transactions/:id/category", async (c) => {
    const { category, similar } = await c.req.json<{ category: string; similar?: boolean }>();
    if (!VALID.has(category)) return c.json({ error: "unknown category" }, 400);
    const [t] = await sql`update transactions set category_id = ${category}, category_source = 'user', category_confidence = 1
                          where id = ${c.req.param("id")} and owner = ${c.get("owner")} returning counterparty, merchant`;
    if (!t) return c.json({ error: "not found" }, 404);
    if (similar) {
      const pattern = t.merchant ?? merchantKey(String(t.counterparty ?? ""));
      if (pattern) {
        await sql`insert into rules (owner, field, pattern, category_id) values (${c.get("owner")}, 'merchant', ${pattern}, ${category})
                  on conflict (owner, field, pattern) do update set category_id = excluded.category_id`;
        await recategorise(c.get("owner"));
      }
    }
    return c.json({ ok: true });
  });

  app.get("/rules", async (c) => c.json({ rules: await sql`select id, field, pattern, category_id, created_at from rules where owner = ${c.get("owner")} order by created_at desc` }));
  app.delete("/rules/:id", async (c) => {
    await sql`delete from rules where id = ${c.req.param("id")} and owner = ${c.get("owner")}`;
    await recategorise(c.get("owner"));
    return c.json({ ok: true });
  });

  /** Spending per category for a month range; transfers and savings are reported apart. */
  app.get("/spending", async (c) => {
    const from = c.req.query("from") ?? new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 7);
    const to = c.req.query("to") ?? new Date().toISOString().slice(0, 7);
    const owner = c.get("owner");
    const rows = await sql`
      with ${netSpending(owner, from, to)}
      select to_char(date_trunc('month', booking_date), 'YYYY-MM') as month, coalesce(category_id, 'other.uncategorised') as category, sum(amount)::bigint as amount, count(*)::int as n
      from net group by 1, 2 order by 1, 2`;
    const merchants = await sql`
      select merchant, category_id as category, -sum(amount)::bigint as spent, count(*)::int as n
      from transactions t join categories k on k.id = t.category_id
      where t.owner = ${owner} and k.kind = 'expense' and amount < 0 and to_char(booking_date, 'YYYY-MM') between ${from} and ${to}
      group by 1, 2 order by 3 desc limit 25`;
    return c.json({ from, to, rows, merchants });
  });

  /**
   * What investments cost, per year and kind. Reporting detail from fund documents; never added to bookings.
   * `amount` is integer Rappen as a string (a bigint sum), like the totals of /summary/monthly.
   */
  app.get("/fees", async (c) => {
    const rows = await sql`select fee_date::text as date, kind, amount::text as amount from fees where owner = ${c.get("owner")}`;
    return c.json({ fees: totalFees(rows as never) });
  });

  /**
   * Computed aggregates and fixed-text facts for one month: all an insight writer may see.
   * `month` defaults to the last complete month, so a half-finished current month is never
   * compared with full ones. Pass `month=YYYY-MM` to look at another (including the current) month.
   */
  app.get("/insights", async (c) => {
    const month = c.req.query("month") ?? lastCompleteMonth(new Date());
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return c.json({ error: "month must be YYYY-MM" }, 400);
    const owner = c.get("owner");
    const rows = await sql`
      with ${netSpending(owner, insightsWindow(month), month)}
      select to_char(booking_date, 'YYYY-MM') as month, coalesce(category_id, 'other.uncategorised') as category, sum(amount)::bigint as amount
      from net group by 1, 2`;
    return c.json(computeAggregates(toMonthCategories(rows), month));
  });

  app.get("/budgets", async (c) => c.json({ budgets: await sql`select category_id, monthly_limit from budgets where owner = ${c.get("owner")}` }));
  app.put("/budgets/:category", async (c) => {
    const { limit } = await c.req.json<{ limit: number | null }>();
    const cat = c.req.param("category");
    if (!VALID.has(cat)) return c.json({ error: "unknown category" }, 400);
    if (!limit) await sql`delete from budgets where owner = ${c.get("owner")} and category_id = ${cat}`;
    else await sql`insert into budgets (owner, category_id, monthly_limit) values (${c.get("owner")}, ${cat}, ${Math.round(limit)})
                   on conflict (owner, category_id) do update set monthly_limit = excluded.monthly_limit`;
    return c.json({ ok: true });
  });

  app.get("/goals", async (c) => c.json({ goals: await sql`select id, name, target, saved, due from goals where owner = ${c.get("owner")} order by created_at` }));
  app.post("/goals", async (c) => {
    const g = await c.req.json<{ name: string; target: number; saved?: number; due?: string }>();
    if (!g.name || !(g.target > 0)) return c.json({ error: "name and target required" }, 400);
    await sql`insert into goals (owner, name, target, saved, due) values (${c.get("owner")}, ${g.name.slice(0, 80)}, ${Math.round(g.target)}, ${Math.round(g.saved ?? 0)}, ${g.due ?? null})`;
    return c.json({ ok: true });
  });
  app.patch("/goals/:id", async (c) => {
    const g = await c.req.json<{ saved: number }>();
    await sql`update goals set saved = ${Math.round(g.saved)} where id = ${c.req.param("id")} and owner = ${c.get("owner")}`;
    return c.json({ ok: true });
  });
  app.delete("/goals/:id", async (c) => {
    await sql`delete from goals where id = ${c.req.param("id")} and owner = ${c.get("owner")}`;
    return c.json({ ok: true });
  });

  /** One booking with its reimbursement links and candidate paybacks (money in within 60 days). */
  app.get("/transactions/:id", async (c) => {
    const owner = c.get("owner");
    const [t] = await sql`select t.*, a.kind as account_kind from transactions t join accounts a on a.id = t.account_id where t.id = ${c.req.param("id")} and t.owner = ${owner}`;
    if (!t) return c.json({ error: "not found" }, 404);
    const linked = await sql`select i.id, i.booking_date, i.amount, i.counterparty from reimbursements r join transactions i on i.id = r.income_id where r.expense_id = ${t.id}`;
    const candidates = t.amount < 0 ? await sql`
      select id, booking_date, amount, counterparty from transactions
      where owner = ${owner} and amount > 0 and amount <= ${-t.amount} and booking_date between ${t.booking_date} and ${t.booking_date}::date + 60
        and id not in (select income_id from reimbursements where owner = ${owner})
        and coalesce(category_id, '') not like 'transfer.%' and coalesce(category_id, '') <> 'income.salary'
      order by booking_date limit 30` : [];
    return c.json({ transaction: t, linked, candidates });
  });
  app.post("/transactions/:id/reimbursements", async (c) => {
    const { incomeId } = await c.req.json<{ incomeId: string }>();
    const owner = c.get("owner");
    const [ok] = await sql`select 1 from transactions e, transactions i where e.id = ${c.req.param("id")} and i.id = ${incomeId}
                           and e.owner = ${owner} and i.owner = ${owner} and e.amount < 0 and i.amount > 0`;
    if (!ok) return c.json({ error: "invalid pair" }, 400);
    await sql`insert into reimbursements (owner, expense_id, income_id) values (${owner}, ${c.req.param("id")}, ${incomeId}) on conflict (income_id) do nothing`;
    return c.json({ ok: true });
  });
  app.delete("/reimbursements/:incomeId", async (c) => {
    await sql`delete from reimbursements where income_id = ${c.req.param("incomeId")} and owner = ${c.get("owner")}`;
    return c.json({ ok: true });
  });

  app.post("/recategorise", async (c) => {
    await recategorise(c.get("owner"));
    return c.json({ queued: true });
  });

  return app;
}
