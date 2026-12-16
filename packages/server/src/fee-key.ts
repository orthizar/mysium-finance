/** Dedupe key of a fee: the document's trade key plus the account, never the file, so a re-scan of the same document collapses. */
export function feeKey(account: string | undefined, tradeKey: string, kind: string): string {
  return [account ?? "", tradeKey, kind].join("|");
}
