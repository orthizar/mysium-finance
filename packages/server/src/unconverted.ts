/** What a franc total leaves out for lack of a rate (RFC 0012): per currency, in that currency. */
export interface Unconverted {
  currency: string;
  /** Signed, in hundredths of the currency. */
  amount: string;
  /** Bookings. */
  count: number;
}

/** The parts of a finer breakdown added up per currency. */
export function unconvertedOf(parts: readonly Unconverted[]): Unconverted[] {
  const sum = new Map<string, { amount: bigint; count: number }>();
  for (const p of parts) {
    const s = sum.get(p.currency) ?? { amount: 0n, count: 0 };
    sum.set(p.currency, { amount: s.amount + BigInt(p.amount), count: s.count + p.count });
  }
  return [...sum].sort(([a], [b]) => a.localeCompare(b)).map(([currency, s]) => ({ currency, amount: String(s.amount), count: s.count }));
}
