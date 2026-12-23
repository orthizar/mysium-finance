import { db, orm, PriceError, schema, zurichDay, type PriceSource, type Sql } from "@finance/core";
import { householdOf, workerRun } from "./scope";

const { and, eq, like, sql: q } = orm;
const { prices, priceStatus } = schema;

export const CRYPTO_EVERY_MS = 15 * 60_000;

/**
 * Fetch the followed coins of every household that is due (RFC 0007). One request for all CHF pairs
 * serves everybody, so the source learns neither coins nor households. A failure keeps the last price
 * and is recorded per coin; it never writes a zero. Returns the number of households refreshed.
 */
export async function refreshCryptoPrices(pool: Sql, source: PriceSource, now = new Date()): Promise<number> {
  // A minute of slack, so a tick that runs every minute still fetches every 15 and not every 16.
  const before = new Date(now.getTime() - CRYPTO_EVERY_MS + 60_000);
  const due = await pool<{ id: string }[]>`select id from price_households_due(${before}) as id`;
  if (!due.length) return 0;
  let quotes = new Map<string, string>();
  let failure: string | null = null;
  try {
    quotes = await source.latest();
  } catch (e) {
    failure = e instanceof PriceError ? e.message : "The price source failed";
    console.error(`[prices] ${source.id}: ${failure}`);
  }
  const day = zurichDay(now);
  for (const { id } of due) {
    try {
      await workerRun(pool, id)(async (tx) => {
        const d = db(tx);
        const followed = await d.select({ instrument: priceStatus.instrument }).from(priceStatus).where(and(householdOf(priceStatus, id), like(priceStatus.instrument, "crypto:%")));
        for (const { instrument } of followed) {
          const price = quotes.get(instrument.slice("crypto:".length));
          if (price !== undefined)
            await d
              .insert(prices)
              .values({ householdId: id, instrument, asOf: day, price, source: source.id, fetchedAt: now })
              .onConflictDoUpdate({ target: [prices.householdId, prices.instrument, prices.asOf, prices.source], set: { price: q`excluded.price`, fetchedAt: now } });
          await d
            .update(priceStatus)
            .set({ checkedAt: now, ...(price !== undefined ? { lastSuccessAt: now, lastError: null } : { lastError: failure ?? "Kraken has no current CHF price for this coin" }) })
            .where(and(householdOf(priceStatus, id), eq(priceStatus.instrument, instrument)));
        }
      });
    } catch (e) {
      // One household that cannot be written must not leave the others without prices.
      console.error(`[prices] household not updated: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return due.length;
}
