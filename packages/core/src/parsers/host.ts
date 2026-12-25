/** The host's reconciliation rules (RFC 0005). Parsers report checks; only this decides. */
import type { Check, ParsedDoc } from "./common";

/** A tolerance counts only with a stated reason. The parser's own `ok` can only make it stricter. */
const passes = (c: Check) =>
  c.ok && (!c.tolerance || !!c.tolerance.reason.trim()) && Math.abs(c.expected - c.actual) <= (c.tolerance?.rappen ?? 0);

/**
 * Whether the result carries money and so needs a check against a printed total: every statement
 * that may book, and evidence with trades or holdings. A single-booking proof never books, and
 * some documents (card interest, e-tax statement) print no total and only carry fields.
 */
const needsTotal = (r: ParsedDoc) => (r.kind === "evidence" ? r.trades.length + r.holdings.length > 0 : !r.proof);

export function enforce<T extends ParsedDoc>(r: T): T {
  // Only named when nothing else fails: a result that already goes to review says why itself.
  const missing = needsTotal(r) && !r.checks.some((c) => c.kind === "total") && r.checks.every(passes);
  const checks = missing ? [...r.checks, { name: "a check against a printed total", expected: 1, actual: 0, unit: "count" as const, ok: false }] : r.checks;
  return { ...r, checks, reconciled: checks.length > 0 && checks.every(passes) };
}
