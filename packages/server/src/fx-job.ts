// The rate sync (RFC 0012): one job for the whole instance, as `fx_history` is. It asks for the days
// between the earliest foreign booking and today that are not stored, and never changes a stored one.
import { isCurrency, zurichDay, type FxSource, type Sql } from "@finance/core";
import { systemTx } from "./blob-gc";

export const FX_JOB = "fx-sync";
/** Days asked before the first wanted one, to have the rate a weekend or holiday carries. */
const LEAD = 10;
/** Days per request. */
const CHUNK = 365;
/** The first ECB reference rates; a date before it is a misread one. */
const FIRST = "1999-01-01";

const day = (iso: string, plus: number) => new Date(Date.parse(iso) + plus * 86_400_000).toISOString().slice(0, 10);

/** The earliest day wanted per supported currency. */
async function needs(pool: Sql): Promise<Record<string, string>> {
  const rows = await pool<{ currency: string; since: string }[]>`select currency, since::text as since from fx_needs()`;
  return Object.fromEntries(rows.filter((r) => isCurrency(r.currency)).map((r) => [r.currency, r.since < FIRST ? FIRST : r.since]));
}

/**
 * Queue a run when there is foreign money and either none was queued for a day, or something older
 * than the last run knew of has been imported. Returns whether one was queued.
 */
export async function enqueueFxSyncIfDue(pool: Sql): Promise<boolean> {
  return pool.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('fx-schedule', 0))`;
    const want = Object.entries(await needs(tx as unknown as Sql));
    if (!want.length) return false;
    const [last] = await tx`select status, payload -> 'needs' as needs, created_at > now() - interval '1 day' as recent
      from jobs where kind = ${FX_JOB} and household_id is null order by id desc limit 1`;
    if (last?.status === "queued" || last?.status === "running") return false;
    const knew = (last?.needs ?? {}) as Record<string, string>;
    if (last?.recent && want.every(([currency, since]) => knew[currency] && knew[currency] <= since)) return false;
    await tx`insert into jobs (kind, payload, requires) values (${FX_JOB}, ${tx.json({ needs: Object.fromEntries(want) })}, 'cpu')`;
    return true;
  }) as Promise<boolean>;
}

/** The runs of days from `from` to `to` that are not in `stored`, at most `CHUNK` days each. */
function gaps(from: string, to: string, stored: Set<string>): [string, string][] {
  const out: [string, string][] = [];
  let start: string | undefined;
  let length = 0;
  for (let d = from; d <= to; d = day(d, 1)) {
    if (!stored.has(d)) {
      start ??= d;
      length++;
    }
    if (start && (stored.has(d) || length === CHUNK || d === to)) {
      out.push([start, stored.has(d) ? day(d, -1) : d]);
      start = undefined;
      length = 0;
    }
  }
  return out;
}

/**
 * Fetch and store what is missing. A day is stored only once a publication on or after it is in the
 * answer: today before the publication, or a weekend without a working day after it, is asked again
 * later. A request that fails or answers nonsense stores nothing and ends its currency; the others still run, and
 * the first failure is thrown so the job queue retries. Returns the number of days stored.
 */
export async function syncFxRates(pool: Sql, source: FxSource, now = new Date()): Promise<number> {
  const today = zurichDay(now);
  let added = 0;
  let failure: unknown;
  for (const [currency, since] of Object.entries(await needs(pool))) {
    const have = await systemTx(pool, async (tx) => new Set((await tx`select date::text as date from fx_history where currency = ${currency} and date >= ${since}`).map((r) => r.date as string)));
    for (const [first, last] of gaps(since, today, have)) {
      try {
        // Also after the gap, or a weekend at its end would never see the publication that closes it.
        const until = day(last, LEAD) < today ? day(last, LEAD) : today;
        const published = (await source.rates(currency, day(first, -LEAD), until)).sort((a, b) => a.date.localeCompare(b.date));
        const newest = published.at(-1)?.date ?? "";
        const rows: { currency: string; date: string; rate: string; published_on: string; provider: string }[] = [];
        let i = -1;
        for (let d = first; d <= last && d <= newest; d = day(d, 1)) {
          while (i + 1 < published.length && published[i + 1]!.date <= d) i++;
          const p = published[i];
          if (p) rows.push({ currency, date: d, rate: p.rate, published_on: p.date, provider: source.provider });
        }
        if (rows.length) added += await systemTx(pool, async (tx) => (await tx`insert into fx_history ${tx(rows)} on conflict (currency, date) do nothing`).count);
      } catch (e) {
        failure ??= e;
        break; // a source that is down is not asked once per year of history
      }
    }
  }
  if (failure) throw failure;
  return added;
}
