import { check, type Check } from "@finance/core";

/** A statement's period as ISO dates, inclusive; a missing bound is open. */
export interface Period {
  start?: string | null;
  end?: string | null;
}

export const overlaps = (a: Period, b: Period) =>
  (a.start ?? "") <= (b.end ?? "9999-12-31") && (b.start ?? "") <= (a.end ?? "9999-12-31");

/**
 * Whether a statement may create bookings given the statements already stored for the same
 * owner and account. Another file (a camt.053 and the PDF of the same month, say) words its
 * booking texts differently, so the per-booking dedupe key cannot catch it: any overlap in
 * period keeps the new statement as evidence only, and the failed check sends it to review.
 */
export function coverage(s: Period, existing: Period[]): Check {
  return check("period not already booked from another statement", 0, existing.filter((e) => overlaps(s, e)).length);
}

/** Check names of a file with several statements, made unique by position and period. */
export function labelChecks(stmts: { account: string; periodStart?: string; periodEnd?: string }[], checks: Check[][]): Check[] {
  if (stmts.length < 2) return checks.flat();
  return stmts.flatMap((s, i) => {
    const label = `statement ${i + 1} (${s.account || "no account"}, ${s.periodStart ?? "?"} to ${s.periodEnd ?? "?"})`;
    return (checks[i] ?? []).map((c) => ({ ...c, name: `${label}: ${c.name}` }));
  });
}
