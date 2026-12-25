/** The Overview's figures, on the same "usual" and ring as the Insights page (`usual.ts`). */
import { againstUsual, elapsed, incomeParts, ledger, usualFrom, usualMonths, type BookingCounts, type Cat, type SpendRow } from "./usual";
import { defaultMonth } from "./period";

/** A group must move by this much to be worth naming: CHF 50. */
const NOTABLE = 5000;

export function monthSummary(rows: SpendRow[], cats: Cat[], month: string, today: string, have: readonly string[], counts: BookingCounts) {
  const l = ledger(rows, cats);
  const base = usualMonths(month, new Set(have), defaultMonth(today));
  const part = elapsed(month, today);
  const groups = againstUsual(l, cats, month, base, part).map((g) => ({ ...g, n: counts.groups[g.id] ?? 0 }));
  const spent = l.spending(month);
  const largest = [...groups].sort((a, b) => b.spent - a.spent)[0];
  // Of the spending before refunds, as the ring: a share of the netted total could pass 100 %.
  const gross = groups.reduce((a, g) => a + Math.max(0, g.spent), 0);
  return {
    base,
    partial: Boolean(part),
    elapsed: part?.day,
    spent,
    ...usualFrom(base.length ? groups.reduce((a, g) => a + g.net!, 0) : null),
    income: l.income(month),
    groups,
    movers: groups.filter((g) => g.id !== "other" && g.usual !== null && g.spent >= 0 && Math.abs(g.spent - g.usual) >= NOTABLE),
    ring: incomeParts(l, month),
    largest: largest && largest.spent > 0 ? { ...largest, share: Math.round((largest.spent * 100) / gross) } : null,
    uncategorised: -l.expenses(month).filter((r) => r.category === "other.uncategorised").reduce((a, r) => a + Number(r.amount), 0),
    bookings: counts.all,
    unconfirmed: l.unconfirmed(month),
  };
}
