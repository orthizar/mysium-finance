import { expect, test } from "bun:test";
import type { Sql } from "@finance/core";
import { Hono } from "hono";
import { money } from "./money";

// No database here: a fake tagged template records the SQL text and parameters each request
// sends, so the shared netting fragment can be pinned. This does not run the SQL.
type Q = { __q: true; strings: readonly string[]; values: unknown[] };
type Call = { text: string; values: unknown[] };

function flatten(q: Q, values: unknown[]): string {
  let out = q.strings[0]!;
  q.values.forEach((v, i) => {
    if (v && typeof v === "object" && (v as Q).__q) out += flatten(v as Q, values);
    else {
      values.push(v);
      out += `$${values.length}`;
    }
    out += q.strings[i + 1]!;
  });
  return out;
}

function harness() {
  const calls: Call[] = [];
  const fake = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q: Q & { then: (ok: (v: unknown[]) => void) => void } = {
      __q: true,
      strings,
      values,
      then(ok) {
        const vs: unknown[] = [];
        calls.push({ text: flatten(q, vs).replace(/\s+/g, " ").trim(), values: vs });
        ok([]);
      },
    };
    return q;
  };
  const app = new Hono<{ Variables: { owner: string } }>();
  app.use("*", async (c, next) => {
    c.set("owner", "owner-a");
    await next();
  });
  app.route("/", money(fake as unknown as Sql));
  return { app, calls };
}

// The /spending netting query exactly as it was before the helper was shared with /insights.
const SPENDING_BEFORE = `
      with net as (
        select t.id, t.booking_date, t.category_id, t.merchant,
          t.amount + coalesce((select sum(i.amount) from reimbursements r join transactions i on i.id = r.income_id where r.expense_id = t.id), 0) as amount
        from transactions t
        where t.owner = $1 and t.id not in (select income_id from reimbursements where owner = $2)
          and to_char(t.booking_date, 'YYYY-MM') between $3 and $4
      )
      select to_char(date_trunc('month', booking_date), 'YYYY-MM') as month, coalesce(category_id, 'other.uncategorised') as category, sum(amount)::bigint as amount, count(*)::int as n
      from net group by 1, 2 order by 1, 2`
  .replace(/\s+/g, " ")
  .trim();

test("/spending sends the same netting query and parameters as before the helper was shared", async () => {
  const { app, calls } = harness();
  expect((await app.request("/spending?from=2025-01&to=2025-04")).status).toBe(200);
  expect(calls[0]!.text).toBe(SPENDING_BEFORE);
  expect(calls[0]!.values).toEqual(["owner-a", "owner-a", "2025-01", "2025-04"]);
});

test("/insights uses the same netting, the owner, and a window of three months before the month", async () => {
  const { app, calls } = harness();
  expect((await app.request("/insights?month=2025-04")).status).toBe(200);
  const c = calls[0]!;
  const netting = SPENDING_BEFORE.slice(SPENDING_BEFORE.indexOf("net as ("), SPENDING_BEFORE.indexOf(") select to_char") + 1);
  expect(c.text).toContain(netting);
  expect(c.values).toEqual(["owner-a", "owner-a", "2025-01", "2025-04"]);
});

test("/insights refuses a malformed month before touching the database", async () => {
  const { app, calls } = harness();
  for (const m of ["2025-13", "2025-4", "x", "2025-04-01", "2025-00"]) {
    expect((await app.request(`/insights?month=${m}`)).status).toBe(400);
  }
  expect(calls).toEqual([]);
});
