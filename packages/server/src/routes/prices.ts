import { cryptoSetting, instrumentOf, isStale, orm, parsePriceCsv, priceDate, priceText, schema, type PriceRow } from "@finance/core";
import { Hono, type Context } from "hono";
import type { Env } from "../identity";
import { ctxOf, dbOf, visible, type Ctx } from "../scope";

const { and, eq, inArray, like, sql: q } = orm;
const { holdings, prices, priceStatus } = schema;

const bad = (c: Context, code: string, extra: object = {}) => c.json({ error: "invalid request", code, ...extra }, 400);

/** Store entered prices (the newest entry for a day wins). A coin that gets a price is followed. */
async function store(c: Context<Env>, rows: PriceRow[], source: "manual" | "csv") {
  const d = dbOf(c);
  const { householdId } = ctxOf(c);
  for (const r of rows) {
    await d
      .insert(prices)
      .values({ householdId, instrument: r.instrument, asOf: r.date, price: r.price, source })
      .onConflictDoUpdate({ target: [prices.householdId, prices.instrument, prices.asOf, prices.source], set: { price: q`excluded.price`, fetchedAt: q`now()` } });
  }
  const coins = [...new Set(rows.map((r) => r.instrument).filter((i) => i.startsWith("crypto:")))];
  if (coins.length) await d.insert(priceStatus).values(coins.map((instrument) => ({ householdId, instrument }))).onConflictDoNothing();
}

/** The newest entered or fetched price per instrument; on the same day manual beats CSV beats Kraken. */
async function latestPrices(c: Context<Env>, ctx: Ctx, instruments: string[]) {
  if (!instruments.length) return new Map<string, { price: string; date: string; source: string; fetchedAt: Date }>();
  const rows = await dbOf(c)
    .selectDistinctOn([prices.instrument], { instrument: prices.instrument, price: q<string>`trim_scale(${prices.price})::text`, date: prices.asOf, source: prices.source, fetchedAt: prices.fetchedAt })
    .from(prices)
    .where(and(visible(prices, ctx), inArray(prices.instrument, instruments)))
    .orderBy(prices.instrument, q`${prices.asOf} desc`, q`case ${prices.source} when 'manual' then 0 when 'csv' then 1 else 2 end`);
  return new Map(rows.map((r) => [r.instrument, r]));
}

/**
 * The newest statement position per security and depot. A row without a depot number is left out when
 * a numbered one of the same security is at least as new (the same position read twice).
 */
async function positions(c: Context<Env>, ctx: Ctx) {
  const rows = await dbOf(c)
    .select({
      id: holdings.id,
      isin: holdings.isin,
      name: holdings.name,
      account: holdings.account,
      currency: holdings.currency,
      asOf: holdings.asOf,
      units: q<string>`trim_scale(${holdings.units})::text`,
      price: q<string>`trim_scale(${holdings.price})::text`,
      value: q<string>`${holdings.value}::text`,
    })
    .from(holdings)
    .where(visible(holdings, ctx));
  const newest = new Map<string, string>(); // depot -> date of its latest statement
  for (const r of rows) if (r.asOf > (newest.get(r.account ?? "") ?? "")) newest.set(r.account ?? "", r.asOf);
  const current = rows.filter((r) => r.asOf === newest.get(r.account ?? ""));
  return current
    .filter((r) => r.account !== null || !current.some((o) => o.account !== null && o.isin === r.isin && o.asOf >= r.asOf))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.account ?? "").localeCompare(b.account ?? ""));
}

/** Holdings valued with the newest price, followed coins, manual entry and CSV import (RFC 0007). */
export function priceRoutes() {
  const app = new Hono<Env>();

  app.get("/prices", async (c) => {
    const ctx = ctxOf(c);
    const d = dbOf(c);
    const now = new Date();
    const held = await positions(c, ctx);
    const status = await d
      .select({ instrument: priceStatus.instrument, checkedAt: priceStatus.checkedAt, lastSuccessAt: priceStatus.lastSuccessAt, lastError: priceStatus.lastError })
      .from(priceStatus)
      .where(and(visible(priceStatus, ctx), like(priceStatus.instrument, "crypto:%")))
      .orderBy(priceStatus.instrument);
    const latest = await latestPrices(c, ctx, [...new Set([...held.map((h) => `isin:${h.isin}`), ...status.map((s) => s.instrument)])]);

    let total = 0n;
    const valued = [];
    for (const h of held) {
      const instrument = `isin:${h.isin}`;
      const entered = latest.get(instrument);
      // An entered price replaces the statement's from the statement's day on.
      const use = entered && entered.date >= h.asOf ? entered : undefined;
      // The statement's own value (CHF, the bank's rounding) stands as long as its price does.
      const value = use
        ? (await d.select({ v: q<string>`round(${holdings.units} * ${use.price}::numeric * 100)::bigint::text` }).from(holdings).where(and(eq(holdings.id, h.id), visible(holdings, ctx))))[0]!.v
        : h.value;
      total += BigInt(value);
      const price = use ? { price: use.price, currency: "CHF", date: use.date, source: use.source } : { price: h.price, currency: h.currency, date: h.asOf, source: "statement" };
      const stale = isStale({ instrument, source: price.source, date: price.date, fetchedAt: use?.fetchedAt }, now);
      valued.push({ instrument, name: h.name, account: h.account, units: h.units, statement_date: h.asOf, value, ...price, stale });
    }
    const coins = status.map((s) => {
      const p = latest.get(s.instrument);
      return {
        instrument: s.instrument,
        price: p?.price ?? null,
        date: p?.date ?? null,
        source: p?.source ?? null,
        fetched_at: p?.fetchedAt ?? null,
        checked_at: s.checkedAt,
        error: s.lastError,
        stale: !p || isStale({ instrument: s.instrument, ...p }, now),
      };
    });
    return c.json({ crypto_source: cryptoSetting(), total: total.toString(), stale: valued.some((v) => v.stale), positions: valued, coins });
  });

  app.post("/prices", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { instrument?: unknown; date?: unknown; price?: unknown } | null;
    const instrument = typeof b?.instrument === "string" ? instrumentOf(b.instrument) : undefined;
    const date = typeof b?.date === "string" ? priceDate(b.date, new Date().toISOString().slice(0, 10)) : undefined;
    const price = typeof b?.price === "string" ? priceText(b.price) : undefined; // text only: a JSON number is a float
    if (!instrument) return bad(c, "bad_instrument");
    if (!date) return bad(c, "bad_date");
    if (!price) return bad(c, "bad_price");
    await store(c, [{ instrument, date, price }], "manual");
    return c.json({ ok: true });
  });

  app.post("/prices/import", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { csv?: unknown } | null;
    if (typeof b?.csv !== "string") return bad(c, "invalid");
    const { rows, badLines } = parsePriceCsv(b.csv, new Date().toISOString().slice(0, 10));
    if (badLines.length || !rows.length) return bad(c, "bad_csv", { lines: badLines.slice(0, 20) });
    await store(c, rows, "csv");
    return c.json({ imported: rows.length });
  });

  /** Follow a coin: Kraken prices for it from the next run on (when the operator switched it on). */
  app.put("/prices/coins/:coin", async (c) => {
    const instrument = instrumentOf(`crypto:${c.req.param("coin")}`);
    if (!instrument) return bad(c, "bad_instrument");
    await dbOf(c).insert(priceStatus).values({ householdId: ctxOf(c).householdId, instrument }).onConflictDoNothing();
    return c.json({ ok: true });
  });

  /** Stop following a coin and drop its prices. */
  app.delete("/prices/coins/:coin", async (c) => {
    const instrument = instrumentOf(`crypto:${c.req.param("coin")}`);
    if (!instrument) return bad(c, "bad_instrument");
    const d = dbOf(c);
    const ctx = ctxOf(c);
    await d.delete(priceStatus).where(and(visible(priceStatus, ctx), eq(priceStatus.instrument, instrument)));
    await d.delete(prices).where(and(visible(prices, ctx), eq(prices.instrument, instrument)));
    return c.json({ ok: true });
  });

  /** Undo entered prices of one day (manual and CSV; fetched ones replace themselves). */
  app.delete("/prices/:instrument/:date", async (c) => {
    const instrument = instrumentOf(c.req.param("instrument"));
    const date = priceDate(c.req.param("date"), "9999-12-31");
    if (!instrument || !date) return bad(c, "invalid");
    await dbOf(c)
      .delete(prices)
      .where(and(visible(prices, ctxOf(c)), eq(prices.instrument, instrument), eq(prices.asOf, date), inArray(prices.source, ["manual", "csv"])));
    return c.json({ ok: true });
  });

  return app;
}
