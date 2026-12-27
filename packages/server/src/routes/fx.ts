import { fxSettings, isCurrency, orm, priceDate, priceText, schema, zurichDay } from "@finance/core";
import { Hono } from "hono";
import type { Env } from "../identity";
import { problemOf } from "../job-problem";
import { ctxOf, dbOf, txOf, visible } from "../scope";
import { fail } from "./errors";

const { and, asc, desc, eq, sql: q } = orm;
const { fxHistory, fxRates } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Exchange rates a member enters (RFC 0012), CHF per one unit of a currency. A rate is shared with
 * the household unless its author keeps it private; a private one converts only their private
 * bookings. It overrides the synced rate of its day. Mounted under /v1.
 */
export function fxRoutes() {
  const { sync } = fxSettings();
  const app = new Hono<Env>();

  app.get("/fx/rates", async (c) => {
    const d = dbOf(c);
    const rates = await d
      .select({ id: fxRates.id, currency: fxRates.currency, date: fxRates.asOf, rate: q<string>`trim_scale(${fxRates.rate})::text`, private: q<boolean>`${fxRates.privateTo} is not null` })
      .from(fxRates)
      .where(visible(fxRates, ctxOf(c)))
      .orderBy(asc(fxRates.currency), desc(fxRates.asOf), asc(fxRates.id));
    // The synced history is public and the same for every household: it has none to filter by.
    const synced = await d
      .selectDistinctOn([fxHistory.currency], { currency: fxHistory.currency, date: fxHistory.date, rate: q<string>`trim_scale(${fxHistory.rate})::text`, publishedOn: fxHistory.publishedOn, provider: fxHistory.provider })
      .from(fxHistory)
      .orderBy(fxHistory.currency, desc(fxHistory.date));
    // The last run that was tried, as the jobs screen shows it: only to somebody with foreign money, and
    // as a code. The job is the instance's, so it has no household to filter by.
    const ctx = ctxOf(c);
    const [job] = await txOf(c)`
      select error from jobs where kind = 'fx-sync' and household_id is null and (status in ('done', 'failed') or attempts > 0)
        and exists (select 1 from transactions t where t.household_id = ${ctx.householdId} and (t.private_to is null or t.private_to = ${ctx.userId}) and t.currency <> 'CHF')
      order by id desc limit 1`;
    return c.json({ rates, synced, sync: { enabled: sync, problem: problemOf((job?.error as string | null) ?? null) } });
  });

  /** Enter a rate; a second one for the same currency, day and visibility replaces the first. */
  app.put("/fx/rates", async (c) => {
    const ctx = ctxOf(c);
    const b = (await c.req.json().catch(() => null)) as { currency?: unknown; date?: unknown; rate?: unknown; private?: unknown } | null;
    const currency = isCurrency(b?.currency) && b.currency !== "CHF" ? b.currency : undefined;
    const date = typeof b?.date === "string" ? priceDate(b.date, zurichDay(new Date())) : undefined;
    const rate = typeof b?.rate === "string" ? priceText(b.rate) : undefined; // text only: a JSON number is a float
    if (!currency || !date || !rate || (b?.private !== undefined && typeof b.private !== "boolean")) return fail(c, "invalid");
    const [row] = await dbOf(c)
      .insert(fxRates)
      .values({ householdId: ctx.householdId, privateTo: b?.private ? ctx.userId : null, currency, asOf: date, rate })
      .onConflictDoUpdate({ target: [fxRates.householdId, fxRates.currency, fxRates.asOf, fxRates.privateTo], set: { rate: q`excluded.rate` } })
      .returning({ id: fxRates.id });
    return c.json({ id: row!.id });
  });

  app.delete("/fx/rates/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.test(id)) return fail(c, "not_found");
    const gone = await dbOf(c)
      .delete(fxRates)
      .where(and(visible(fxRates, ctxOf(c)), eq(fxRates.id, id)))
      .returning({ id: fxRates.id });
    return gone.length ? c.json({ ok: true }) : fail(c, "not_found");
  });

  return app;
}
