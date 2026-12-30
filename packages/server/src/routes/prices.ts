import { cryptoSetting, instrumentOf, isStale, orm, parsePriceCsv, priceDate, priceText, schema, zurichDay, type PriceRow } from "@finance/core";
import { Hono, type Context } from "hono";
import type { Env } from "../identity";
import { ctxOf, dbOf, txOf, visible, type Ctx } from "../scope";
import { depotId } from "../fee-key";
import { effectiveHoldings } from "../holdings";
import { mergeCryptoExport } from "../crypto-depots";

const { and, eq, inArray, like, sql: q } = orm;
const { files, holdings, parses, prices, priceStatus } = schema;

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

/**
 * A holding's instrument. A coin has no ISIN: its parser stores `crypto:BTC` in the column, or
 * `crypto-value:BTC` when the printed units are too rounded to revalue, which no price can name.
 */
const instrumentFor = (isin: string) => (/^crypto(-value)?:/.test(isin) ? isin : `isin:${isin}`);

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
 * What is held now: per depot, the rows of its latest statement. A statement that lists nothing counts
 * too (everything was sold), known from its parse. Statements without a depot number ("" below):
 *  - their rows give way to any newer numbered statement, and to a numbered row of the same security;
 *  - a newer one replaces a numbered depot's rows of the securities it lists, or all of them when the
 *    household has only one numbered depot.
 */
async function positions(c: Context<Env>, ctx: Ctx) {
  const d = dbOf(c);
  const rows = await d
    .select({
      id: holdings.id,
      isin: holdings.isin,
      name: holdings.name,
      account: holdings.account,
      currency: holdings.currency,
      asOf: holdings.asOf,
      units: q<string>`trim_scale(${holdings.units})::text`,
      price: q<string>`trim_scale(${holdings.price})::text`,
      value: q<string | null>`${holdings.value}::text`,
      source: holdings.source,
      fileId: holdings.fileId,
    })
    .from(holdings)
    .where(visible(holdings, ctx));
  // A position stated by both the bank and a tax statement counts once (holdings.ts).
  const counted = new Set((await effectiveHoldings(txOf(c), ctx)).map((h) => h.id));
  // Only reconciled statements whose parse recorded the depot (or that it has none).
  const statements = await d
    .select({
      account: q<string | null>`${parses.summary}->>'account'`,
      asOf: q<string>`${parses.summary}->>'date'`,
      fileId: parses.fileId,
      uploadedAt: files.uploadedAt,
      lastRow: q<string | null>`${parses.summary}->'fields'->>'lastRow'`,
    })
    .from(parses)
    .innerJoin(files, and(eq(files.id, parses.fileId), visible(files, ctx)))
    .where(and(visible(parses, ctx), eq(parses.current, true), eq(parses.status, "ok"), q`${parses.summary}->>'doc' in ('dep_holdings', 'sq_portfolio', 'revolut_crypto', 'revolut_crypto_csv')`, q`jsonb_exists(${parses.summary}, 'account')`,
      // A crypto export states what is held only when its uploader marked it as complete.
      q`(${parses.summary}->>'doc' <> 'revolut_crypto_csv' or jsonb_exists(${parses.summary}->'fields', 'holdings'))`));
  // The newest all-time export replaces the others wholly: by its last row, then by upload.
  const [latest] = statements
    .filter((s) => s.lastRow !== null)
    .sort((a, b) => b.lastRow!.localeCompare(a.lastRow!) || +b.uploadedAt - +a.uploadedAt || b.fileId.localeCompare(a.fileId));
  const merged = mergeCryptoExport(
    rows.filter((r) => counted.has(r.id) && (r.source !== "export" || r.fileId === latest?.fileId)),
    statements.filter((s) => s.lastRow === null || s === latest),
  );
  const newest = new Map<string, string>(); // depot -> date of its latest statement
  const depot = (account: string | null) => depotId(account ?? "");
  for (const r of [...merged.rows, ...merged.statements]) if (r.asOf && r.asOf > (newest.get(depot(r.account)) ?? "")) newest.set(depot(r.account), r.asOf);
  const current = merged.rows.filter((r) => r.asOf === newest.get(depot(r.account)));
  const unnumbered = newest.get("") ?? "";
  const depots = [...newest].filter(([depot]) => depot !== "");
  // An export states no price: the newest one a statement printed for the coin stays known.
  const printed = new Map<string, { price: string; date: string }>();
  for (const r of rows)
    if (r.price !== null && r.currency === "CHF" && r.asOf > (printed.get(r.isin)?.date ?? "")) printed.set(r.isin, { price: r.price, date: r.asOf });
  return current
    .map((r) => ({ ...r, quoted: r.price === null ? printed.get(r.isin) : undefined }))
    .filter((r) =>
      r.account === null
        ? !depots.some(([, date]) => date > r.asOf) && !current.some((o) => o.account !== null && o.isin === r.isin && o.asOf >= r.asOf)
        : !(unnumbered > r.asOf && (depots.length === 1 || current.some((o) => o.account === null && o.isin === r.isin))),
    )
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
    const latest = await latestPrices(c, ctx, [...new Set([...held.map((h) => instrumentFor(h.isin)), ...status.map((s) => s.instrument)])]);

    let total = 0n;
    let incomplete = false;
    let unpriced = false;
    const valued = [];
    for (const h of held) {
      const instrument = instrumentFor(h.isin);
      const entered = latest.get(instrument);
      // An entered price replaces the statement's from the statement's day on.
      // A quantity from an export has no price of its own: the newer of the last one a statement
      // printed and the last one entered or fetched.
      const since = h.price === null ? (h.quoted?.date ?? "") : h.asOf;
      const use = entered && entered.date >= since ? entered : undefined;
      const quoted = use ? undefined : h.quoted;
      // The statement's own value (CHF, the bank's rounding) stands as long as its price does.
      // A value too large for Rappen in a bigint is left out (null), it does not fail the page.
      const rappen = q`round(${holdings.units} * ${use?.price ?? quoted?.price ?? null}::numeric * 100)`;
      const value = use || quoted
        ? (await d.select({ v: q<string | null>`case when ${rappen} <= 9223372036854775807 then ${rappen}::bigint::text end` }).from(holdings).where(and(eq(holdings.id, h.id), visible(holdings, ctx))))[0]!.v
        : h.value;
      if (value === null) {
        if (use || quoted || h.price !== null) incomplete = true;
        else unpriced = true;
      } else total += BigInt(value);
      const price = use ? { price: use.price, currency: "CHF", date: use.date, source: use.source } : { price: quoted?.price ?? h.price, currency: h.currency, date: quoted?.date ?? h.asOf, source: "statement" };
      const stale = price.price !== null && isStale({ instrument, source: price.source, date: price.date, fetchedAt: use?.fetchedAt }, now);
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
    return c.json({ crypto_source: cryptoSetting(), total: total.toString(), incomplete, unpriced, stale: valued.some((v) => v.stale), positions: valued, coins });
  });

  app.post("/prices", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { instrument?: unknown; date?: unknown; price?: unknown } | null;
    const instrument = typeof b?.instrument === "string" ? instrumentOf(b.instrument) : undefined;
    const date = typeof b?.date === "string" ? priceDate(b.date, zurichDay(new Date())) : undefined;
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
    const { rows, badLines, problem } = parsePriceCsv(b.csv, zurichDay(new Date()));
    if (problem) return bad(c, problem === "unreadable" ? "unreadable_csv" : problem);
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
