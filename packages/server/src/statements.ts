import { check, type Check } from "@finance/core";

/** A statement's period as ISO dates, inclusive; a missing bound is open. */
export interface Period {
  start?: string | null;
  end?: string | null;
  /** Balances in Rappen, where known; they let a shared boundary day be told from a real overlap. */
  opening?: number;
  closing?: number;
}

export const overlaps = (a: Period, b: Period) =>
  (a.start ?? "") <= (b.end ?? "9999-12-31") && (b.start ?? "") <= (a.end ?? "9999-12-31");

/**
 * `next` follows `prev` and they share only the boundary day: a bank without a period element
 * dates the next opening balance with the day the previous one closed. That is no overlap when
 * the balances chain exactly (the previous closing is the next opening), since the next
 * statement's entries then start after the boundary. Any other shared day stays an overlap.
 */
export const chained = (prev: Period, next: Period) =>
  !!prev.start && !!prev.end && !!next.start && !!next.end &&
  prev.start < prev.end && next.start < next.end &&
  prev.end === next.start &&
  prev.closing !== undefined && prev.closing === next.opening;

/** A stored statement's period and the kind of file it came from. */
export interface Stored extends Period {
  kind: string;
}

/**
 * Whether a statement may create bookings given the statements already stored for the same
 * owner and account. A camt.053 words its booking texts differently from the PDF of the same
 * month, so the per-booking dedupe key cannot catch that pair: any overlap in period keeps the
 * new statement as evidence only, and the failed check sends it to review.
 *
 * The check applies only where the dedupe key is blind. A camt.053 is checked against every
 * stored statement; a PDF only against stored camt.053 statements. PDF against PDF is left to
 * the dedupe key, as before, so PDF ingestion behaves as it did without camt.053.
 */
export function coverage(s: Period & { kind: string }, existing: Stored[]): Check {
  const relevant = existing.filter((e) => (s.kind === "camt053" || e.kind === "camt053") && overlaps(s, e) && !chained(e, s) && !chained(s, e));
  return check("period not already booked from another statement", 0, relevant.length);
}

/** Check names of a file with several statements, made unique by position and period. */
export function labelChecks(stmts: { account: string; periodStart?: string; periodEnd?: string }[], checks: Check[][]): Check[] {
  if (stmts.length < 2) return checks.flat();
  return stmts.flatMap((s, i) => {
    const label = `statement ${i + 1} (${s.account || "no account"}, ${s.periodStart ?? "?"} to ${s.periodEnd ?? "?"})`;
    return (checks[i] ?? []).map((c) => ({ ...c, name: `${label}: ${c.name}` }));
  });
}
