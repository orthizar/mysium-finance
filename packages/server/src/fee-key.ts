import { feesOf, type ParsedEvidence, type ParsedFee, type ParsedTrade } from "@finance/core";

/** Dedupe key of a trade: what the document says, never the file, so the same document uploaded twice collapses. */
export function tradeKey(t: ParsedTrade): string {
  return [t.kind, t.date, t.isin ?? "", t.exactUnits ?? t.units ?? "", t.total, ...(t.ref ? [t.currency ?? "CHF", t.ref] : [])].join("|");
}

/**
 * Dedupe key of a fee: `<trade key>|<account>|<kind>|<seq>`. The account is the depot number when
 * the document prints one, so two depots with an identical trade on the same day stay apart. `seq`
 * counts identical fees inside one document, so two of them never collapse. Without a depot number,
 * the same fee in two different files still shares a key: that is the same document re-issued, and
 * counting it twice would double count. A numbered and an unnumbered copy have different keys and
 * are both kept. Migration 006 backfills with the same shape (no account, seq 0).
 */
export function feeKey(trade: string, account: string | undefined, kind: ParsedFee["kind"], seq: number): string {
  return `${trade}|${account ?? ""}|${kind}|${seq}`;
}

export interface FeeRow extends ParsedFee {
  /** The trade's; `amount` is in it. Absent means CHF. */
  currency?: ParsedTrade["currency"];
  account?: string;
  dedupeKey: string;
  /** The key the same fee had before the depot number was known (and in the 006 backfill). */
  legacyKey: string;
}

/** The fee-ledger rows of a parsed fund document. Only a reconciled document yields fees. */
export function feeRows(r: Pick<ParsedEvidence, "reconciled" | "trades" | "account">): FeeRow[] {
  if (!r.reconciled) return [];
  const seen = new Map<string, number>();
  return r.trades.flatMap((t) =>
    feesOf(t).map((f) => {
      const base = feeKey(tradeKey(t), r.account, f.kind, 0);
      const seq = seen.get(base) ?? 0;
      seen.set(base, seq + 1);
      return { ...f, currency: t.currency, account: r.account, dedupeKey: feeKey(tradeKey(t), r.account, f.kind, seq), legacyKey: feeKey(tradeKey(t), undefined, f.kind, seq) };
    }),
  );
}

/** What a depot number may look like when a member types it: digits joined by single "." or "-", as the parser reads it. */
export const DEPOT_NUMBER = /^(?=.{1,30}$)\d+(?:[.-]\d+)*$/;

/** Depot numbers compare without punctuation, so "123.456" and "123456" are one depot. */
export const depotId = (a: string) => a.replace(/[.\-\s]/g, "");

interface DepotRow {
  /** The depot the document prints. */
  account: string | null;
  /** The depot a member chose. */
  assigned: string | null;
}

/** The one spelling shown and stored per depot: a printed one if there is one. */
export function depotLabels(rows: DepotRow[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const spellings of [rows.map((r) => r.account), rows.map((r) => r.assigned)])
    for (const a of spellings.filter((a) => a !== null).sort()) if (!labels.has(depotId(a))) labels.set(depotId(a), a);
  return labels;
}

/** Depot numbers to choose from: all the caller sees, and those a shared row already shows the household. */
export function depotLists(rows: (DepotRow & { private: boolean })[]): { depots: string[]; sharedDepots: string[] } {
  const list = (r: DepotRow[]) => [...depotLabels(r).values()].sort();
  return { depots: list(rows), sharedDepots: list(rows.filter((r) => !r.private)) };
}

/** A fee's key without its depot: the trade, the kind and the sequence number. */
function depotless(dedupeKey: string): string {
  const p = dedupeKey.split("|");
  p[p.length - 3] = "";
  return p.join("|");
}

/**
 * Which rows count. A row without a printed depot may have a twin: the same trade, kind and sequence
 * number with a printed one. It can be the same fee, or another depot's (a flat custody fee), so it
 * is only left out when a member assigned it to the twin's depot (`countedUnder`). Unassigned, it
 * counts and is flagged (`possibleDuplicate`). `depot` is the label of the printed or chosen depot.
 * Pass only rows the caller may see.
 */
export function resolveFees<R extends DepotRow & { dedupeKey: string }>(rows: R[]): (R & { depot: string | null; countedUnder: string | null; possibleDuplicate: string | null })[] {
  const labels = depotLabels(rows);
  const label = (a: string) => labels.get(depotId(a))!;
  const printed = new Map<string, string[]>();
  for (const r of rows) {
    if (r.account === null) continue;
    const k = depotless(r.dedupeKey);
    printed.set(k, [...(printed.get(k) ?? []), label(r.account)].sort());
  }
  return rows.map((r) => {
    const raw = r.account ?? r.assigned;
    const depot = raw === null ? null : label(raw);
    const twins = r.account === null ? (printed.get(depotless(r.dedupeKey)) ?? []) : [];
    return {
      ...r,
      depot,
      countedUnder: r.assigned !== null && depot !== null && twins.includes(depot) ? depot : null,
      possibleDuplicate: r.assigned === null ? (twins[0] ?? null) : null,
    };
  });
}

export interface FeeTotal {
  year: number;
  kind: ParsedFee["kind"];
  /** Integer Rappen as a string (a bigint sum). */
  amount: string;
  n: number;
}

/** Totals per year and kind, newest year first, summed as bigint so no float ever touches an amount. */
export function totalFees(rows: { date: string; kind: ParsedFee["kind"]; amount: number | string | bigint }[]): FeeTotal[] {
  const acc = new Map<string, { year: number; kind: ParsedFee["kind"]; amount: bigint; n: number }>();
  for (const r of rows) {
    const year = Number(r.date.slice(0, 4));
    const k = `${year}|${r.kind}`;
    const cur = acc.get(k) ?? { year, kind: r.kind, amount: 0n, n: 0 };
    cur.amount += BigInt(r.amount);
    cur.n += 1;
    acc.set(k, cur);
  }
  return [...acc.values()]
    .sort((a, b) => b.year - a.year || a.kind.localeCompare(b.kind))
    .map((t) => ({ ...t, amount: t.amount.toString() }));
}
