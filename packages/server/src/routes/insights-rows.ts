import type { MonthCategory } from "@finance/core";

/** The month before `now`, `YYYY-MM` (UTC): the latest month that is over. */
export function lastCompleteMonth(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

/** First month of the query window: the three baseline months before `month`. */
export function insightsWindow(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 4, 1)).toISOString().slice(0, 7);
}

/** Rows as the database returns them (`bigint` sums arrive as strings) to the integer-Rappen input of `computeAggregates`. */
export function toMonthCategories(rows: ReadonlyArray<Record<string, unknown>>): MonthCategory[] {
  return rows.map((r) => {
    const amount = r.amount === null || r.amount === undefined ? NaN : Number(r.amount);
    if (!Number.isSafeInteger(amount)) throw new Error(`amount is not an integer: ${String(r.amount)}`);
    return { month: String(r.month), category: String(r.category), amount };
  });
}
