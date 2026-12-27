// The rate sync (RFC 0012): one job for the whole instance, as `fx_history` is. It asks for the days
// between the earliest foreign booking and today that are not stored, and never changes a stored one.
import { FxError, isCurrency, jobs, zurichDay, type FxSource, type Sql } from "@finance/core";
import { systemTx } from "./blob-gc";

export const FX_JOB = "fx-sync";
/** Days asked before the first wanted one, to have the rate a weekend or holiday carries. */
const LEAD = 10;
/** A publication older than this does not count for a day (`transactions_chf`), so it is not stored for it. */
const MAX_AGE = 9;
/** Days per request. */
const CHUNK = 365;
/** Requests per run: at 30 s each at most, well inside a job's lease. The next run takes the rest. */
export const MAX_REQUESTS = 12;
/** The first ECB reference rates; a date before it is a misread one. */
const FIRST = "1999-01-01";

const day = (iso: string, plus: number) => new Date(Date.parse(iso) + plus * 86_400_000).toISOString().slice(0, 10);

/** The earliest day wanted per supported currency. */
async function needs(pool: Sql): Promise<Record<string, string>> {
  const rows = await pool<{ currency: string; since: string }[]>`select currency, since::text as since from fx_needs()`;
  return Object.fromEntries(rows.filter((r) => isCurrency(r.currency)).map((r) => [r.currency, r.since < FIRST ? FIRST : r.since]));
}

/**
 * Queue a run when there is foreign money and either none was queued for a day, something older
 * than the last run knew of has been imported, or the last run left work. Returns whether one was
 * queued.
 */
export async function enqueueFxSyncIfDue(pool: Sql): Promise<boolean> {
  return pool.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('fx-schedule', 0))`;
    const want = Object.entries(await needs(tx as unknown as Sql));
    if (!want.length) return false;
    const [last] = await tx`select status, payload, created_at > now() - interval '1 day' as recent
      from jobs where kind = ${FX_JOB} and household_id is null order by id desc limit 1`;
    if (last?.status === "queued" || last?.status === "running") return false;
    const knew = (last?.payload?.needs ?? {}) as Record<string, string>;
    if (last?.recent && !last.payload.more && want.every(([currency, since]) => knew[currency] && knew[currency] <= since)) return false;
    await tx`insert into jobs (kind, payload, requires) values (${FX_JOB}, ${tx.json({ needs: Object.fromEntries(want) })}, 'cpu')`;
    return true;
  }) as Promise<boolean>;
}

/** The runs of days from `from` to `to` that are not in `stored`, at most `CHUNK` days each, the newest first. */
function gaps(from: string, to: string, stored: Set<string>): [string, string][] {
  const out: [string, string][] = [];
  let end: string | undefined;
  let length = 0;
  for (let d = to; d >= from; d = day(d, -1)) {
    if (!stored.has(d)) {
      end ??= d;
      length++;
    }
    if (end && (stored.has(d) || length === CHUNK || d === from)) {
      out.push([stored.has(d) ? day(d, 1) : d, end]);
      end = undefined;
      length = 0;
    }
  }
  return out;
}

/**
 * Fetch and store what is missing, newest first. A day is stored only once a publication on or
 * after it is in the answer (today before the publication, or a weekend without a working day after
 * it, is asked again later), and only with a publication at most `MAX_AGE` days older. A request
 * that fails or answers nonsense or nothing stores nothing; the others still run, and the first
 * failure is thrown so the job queue retries. `more`: the run reached its request limit and stored
 * something, so another one has work.
 */
export async function syncFxRates(pool: Sql, source: FxSource, now = new Date(), signal?: AbortSignal): Promise<{ days: number; more: boolean }> {
  const today = zurichDay(now);
  const missing: { currency: string; first: string; last: string }[] = [];
  for (const [currency, since] of Object.entries(await needs(pool))) {
    const have = await systemTx(pool, async (tx) => new Set((await tx`select date::text as date from fx_history where currency = ${currency} and date >= ${since}`).map((r) => r.date as string)));
    for (const [first, last] of gaps(since, today, have)) missing.push({ currency, first, last });
  }
  missing.sort((a, b) => b.last.localeCompare(a.last));

  let days = 0;
  let failure: unknown;
  for (const { currency, first, last } of missing.slice(0, MAX_REQUESTS)) {
    signal?.throwIfAborted();
    try {
      // Also after the gap, or a weekend at its end would never see the publication that closes it.
      const until = day(last, LEAD) < today ? day(last, LEAD) : today;
      const published = (await source.rates(currency, day(first, -LEAD), until, signal)).sort((a, b) => a.date.localeCompare(b.date));
      // Every range asked spans more than a week, so an answer without a rate is not a normal one.
      if (!published.length) throw new FxError("the source has no rates for these days");
      const newest = published.at(-1)!.date;
      const rows: { currency: string; date: string; rate: string; published_on: string; provider: string }[] = [];
      let i = -1;
      for (let d = first; d <= last && d <= newest; d = day(d, 1)) {
        while (i + 1 < published.length && published[i + 1]!.date <= d) i++;
        const p = published[i];
        if (p && p.date >= day(d, -MAX_AGE)) rows.push({ currency, date: d, rate: p.rate, published_on: p.date, provider: source.provider });
      }
      if (rows.length) days += await systemTx(pool, async (tx) => (await tx`insert into fx_history ${tx(rows)} on conflict (currency, date) do nothing`).count);
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure) throw failure;
  return { days, more: missing.length > MAX_REQUESTS && days > 0 };
}

/**
 * Claim and run one due rate sync; false when none is waiting. The worker calls this beside its job
 * loop, so a slow source never holds up parsing. `source` null (FX_SYNC=off): what is still queued
 * is finished without a request.
 */
export async function runNextFxJob(pool: Sql, source: FxSource | null, signal?: AbortSignal): Promise<boolean> {
  const job = await jobs.claim(pool, "cpu", { only: [FX_JOB] });
  if (!job) return false;
  try {
    if (source) {
      const { days, more } = await syncFxRates(pool, source, new Date(), signal);
      if (more) await pool`update jobs set payload = payload || '{"more": true}'::jsonb where id = ${job.id}`;
      console.log(`[worker] stored ${days} days of exchange rates`);
    }
    await jobs.complete(pool, job.id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    // A worker that is stopping spends no attempt.
    await jobs.fail(pool, job.id, msg, !signal?.aborted);
  }
  return true;
}
