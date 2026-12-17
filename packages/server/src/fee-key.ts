import { feesOf, type ParsedEvidence, type ParsedFee, type ParsedTrade } from "@finance/core";

/** Dedupe key of a trade: what the document says, never the file, so the same document uploaded twice collapses. */
export function tradeKey(t: ParsedTrade): string {
  return [t.kind, t.date, t.isin ?? "", t.units ?? "", t.total].join("|");
}

/**
 * Dedupe key of a fee: its trade's key plus the fee kind. Fund documents do not
 * carry a depot number we can read reliably, so two depots (or savings plans)
 * with an identical trade on the same day share a key, exactly as their trades do.
 * Migration 005 backfills with the same rule (`trades.dedupe_key || '|' || kind`).
 */
export function feeKey(trade: string, kind: ParsedFee["kind"]): string {
  return `${trade}|${kind}`;
}

export interface FeeRow extends ParsedFee {
  dedupeKey: string;
}

/** The fee-ledger rows of a parsed fund document. Only a reconciled document yields fees. */
export function feeRows(r: Pick<ParsedEvidence, "reconciled" | "trades">): FeeRow[] {
  if (!r.reconciled) return [];
  return r.trades.flatMap((t) => feesOf(t).map((f) => ({ ...f, dedupeKey: feeKey(tradeKey(t), f.kind) })));
}
