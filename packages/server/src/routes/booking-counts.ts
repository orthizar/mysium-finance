import { CATEGORIES } from "@finance/core";

const kindOf = new Map(CATEGORIES.map((c) => [c.id, c.kind]));

/**
 * Expense and income bookings of one month, each counted once however many categories a receipt
 * split it over. `groups` counts per top-level expense category.
 */
export function bookingCounts(rows: ReadonlyArray<{ id: string; category: string }>) {
  const expense = new Set<string>();
  const income = new Set<string>();
  const groups = new Map<string, Set<string>>();
  for (const r of rows) {
    const kind = kindOf.get(r.category);
    if (kind === "income") income.add(r.id);
    if (kind !== "expense") continue;
    expense.add(r.id);
    const top = r.category.split(".")[0]!;
    groups.set(top, (groups.get(top) ?? new Set()).add(r.id));
  }
  return {
    all: new Set([...expense, ...income]).size,
    expense: expense.size,
    income: income.size,
    groups: Object.fromEntries([...groups].map(([g, ids]) => [g, ids.size])),
  };
}
