// Balances in francs (RFC 0012): each is converted at its own day's rate, as a balance, not as the
// sum of its converted bookings, so franc balances do not reconcile and nothing checks that they do.
import type { Scoped } from "@finance/core";

export interface Balance {
  currency: string;
  day: string;
  privateTo: string | null;
  /** In `currency`. */
  balance: bigint;
}

/** Each balance in francs, in order; null where the day has no rate. Nothing is nothing in any currency. */
export async function inFrancs(sql: Scoped, householdId: string, balances: readonly Balance[]): Promise<(bigint | null)[]> {
  const asIs = (b: Balance) => b.currency === "CHF" || b.balance === 0n;
  const foreign = balances.flatMap((b, i) => (asIs(b) ? [] : [{ i, currency: b.currency, day: b.day, private_to: b.privateTo, balance: String(b.balance) }]));
  const out: (bigint | null)[] = balances.map((b) => (asIs(b) ? b.balance : null));
  if (foreign.length) {
    const rows = await sql`
      select v.i, round(v.balance * r.rate)::bigint::text as chf
      from jsonb_to_recordset(${sql.json(foreign)}) as v(i int, currency text, day date, private_to uuid, balance bigint)
      cross join lateral fx_rate_on(${householdId}, v.currency, v.day, v.private_to) r`;
    for (const r of rows) out[r.i as number] = BigInt(r.chf as string);
  }
  return out;
}
