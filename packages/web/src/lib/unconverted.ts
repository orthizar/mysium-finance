/** What the franc figures leave out for lack of an exchange rate (RFC 0012), as the API says it. */
import { money } from "./format";

export interface Unconverted {
  currency: string;
  /** Signed, hundredths of the currency. */
  amount: string;
  count: number;
}
export interface Missing extends Unconverted {
  month: string;
  category: string;
}

/** One entry per currency. */
export function addUp(parts: readonly Unconverted[]): Unconverted[] {
  const sum = new Map<string, { amount: number; count: number }>();
  for (const p of parts) {
    const s = sum.get(p.currency) ?? { amount: 0, count: 0 };
    sum.set(p.currency, { amount: s.amount + Number(p.amount), count: s.count + p.count });
  }
  return [...sum].sort(([a], [b]) => a.localeCompare(b)).map(([currency, s]) => ({ currency, amount: String(s.amount), count: s.count }));
}

/** Of `months`, the entries whose category is of one of `kinds`. */
export function missingIn(missing: readonly Missing[], months: readonly string[], kinds: readonly string[], cats: readonly { id: string; kind: string }[]): Missing[] {
  const kind = new Map(cats.map((c) => [c.id, c.kind]));
  return missing.filter((m) => months.includes(m.month) && kinds.includes(kind.get(m.category) ?? ""));
}

/**
 * "+ EUR 20.00 without a rate (1 booking)". The sign says what would be added to the figure beside
 * it; `spending` turns it round, since spending is shown as a positive figure.
 */
export function leftOutText(items: readonly Unconverted[], spending = false): string {
  const all = addUp(items);
  const n = all.reduce((a, u) => a + u.count, 0);
  const amounts = all.map((u) => {
    const v = spending ? -Number(u.amount) : Number(u.amount);
    return `${v < 0 ? "\u2212" : "+"} ${money(Math.abs(v), false, u.currency)}`;
  });
  return `${amounts.join(", ")} without a rate (${n} ${n === 1 ? "booking" : "bookings"})`;
}
