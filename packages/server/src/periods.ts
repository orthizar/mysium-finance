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
