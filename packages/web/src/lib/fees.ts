/** The fee ledger as `GET /v1/fees` sends it. Amounts are integer hundredths as strings, summed as bigint. */
export interface Fee {
  id: string;
  date: string;
  kind: "commission" | "custody";
  isin: string | null;
  /** The depot the document prints. */
  account: string | null;
  /** The depot a member chose, only for fees whose document prints none. */
  assigned: string | null;
  /** The printed or chosen depot, in one spelling per depot. */
  depot: string | null;
  /** In `currency`; `amountChf` is its value in Rappen, null without a rate (then in no total). */
  amount: string;
  currency: string;
  amountChf: string | null;
  private: boolean;
  /** Set when a member assigned it to a depot that already has this fee: it is in no total. */
  countedUnder: string | null;
  /** A depot with an identical fee; this one has no number and is counted. */
  possibleDuplicate: string | null;
}

export interface FeeLedger {
  fees: { year: number; kind: Fee["kind"]; amount: string; n: number }[];
  items: Fee[];
  /** Counted fees without a rate, per currency. */
  unconverted: { currency: string; amount: string; count: number }[];
  depots: string[];
  /** Depots already visible to the household: the only ones offered for a shared fee. */
  sharedDepots: string[];
}

export const feeKind = (k: Fee["kind"]) => (k === "custody" ? "Custody fee" : "Commission");

export interface YearRow {
  year: number;
  commission: string;
  custody: string;
  total: string;
}

/** One row per year, newest first, from the per year and kind totals. */
export function byYear(totals: FeeLedger["fees"]): YearRow[] {
  const acc = new Map<number, { commission: bigint; custody: bigint }>();
  for (const t of totals) {
    const y = acc.get(t.year) ?? { commission: 0n, custody: 0n };
    y[t.kind] += BigInt(t.amount);
    acc.set(t.year, y);
  }
  return [...acc]
    .sort(([a], [b]) => b - a)
    .map(([year, y]) => ({ year, commission: String(y.commission), custody: String(y.custody), total: String(y.commission + y.custody) }));
}

/** Counted fees per depot (printed or assigned); `null` is "no depot", listed last. */
export function byDepot(items: Fee[]): { depot: string | null; total: string }[] {
  const acc = new Map<string | null, bigint>();
  for (const f of items) {
    if (f.countedUnder !== null || f.amountChf === null) continue;
    acc.set(f.depot, (acc.get(f.depot) ?? 0n) + BigInt(f.amountChf));
  }
  return [...acc]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([depot, total]) => ({ depot, total: String(total) }));
}
