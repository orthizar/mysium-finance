import type { Check, Sql } from "@finance/core";

/**
 * Statements of the same owner and account whose period overlaps [start, end], not counting
 * `exceptFile`. `onlyCsv` limits it to CSV-sourced ones. Takes the per-account advisory lock
 * first, so two parses of the same account cannot both pass. Another source words bookings
 * differently, so the per-booking dedupe key cannot catch a repeat; overlap decides instead.
 */
export async function overlapping(tx: Sql, owner: string, account: string, start: string | undefined, end: string | undefined, exceptFile: string, onlyCsv: boolean): Promise<Check> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`statement|${owner}|${account}`}, 0))`;
  const [{ n }] = await tx`select count(*)::int as n from statements s
                           join accounts a on a.id = s.account_id join files f on f.id = s.file_id
                           where s.owner = ${owner} and a.number = ${account} and s.file_id <> ${exceptFile}
                             and (${!onlyCsv} or f.kind = 'csv')
                             and coalesce(s.period_start, '0001-01-01') <= ${end ?? "9999-12-31"}::date
                             and coalesce(s.period_end, '9999-12-31') >= ${start ?? "0001-01-01"}::date`;
  return { name: "period not already booked from another statement", expected: 0, actual: n, ok: n === 0 };
}
