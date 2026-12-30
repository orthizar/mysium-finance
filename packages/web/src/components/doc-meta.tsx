export interface FileRow {
  id: string;
  name: string;
  kind: string;
  status: "ok" | "review" | "failed" | null;
  job: string | null;
  /** files.state; "archived" means kept as a document without bookings. */
  state?: string;
  summary: { periodStart?: string; periodEnd?: string; count?: number; proof?: boolean; ocr?: boolean } | null;
  error: string | null;
  /** Additive: only its owner can see it. Missing means shared. */
  private?: boolean;
  size?: number | string;
  uploaded_at?: string;
}

export const KIND: Record<string, string> = {
  rep: "Account statement",
  kk: "Card bill",
  dep: "Fund trade",
  tax: "Interest & fees",
  kk_interest: "Card interest",
  cre: "Credit advice",
  clientis: "Account statement (Clientis)",
  valiant: "Account statement (Valiant)",
  raiffeisen: "Account statement (Raiffeisen)",
  yuh: "Account statement (Yuh)",
  lohnausweis: "Salary certificate",
  visana: "Benefit statement",
  swica: "Benefit statement",
  pillar3a: "Pillar 3a certificate",
  camt053: "Account statement (camt.053)",
  sq_dividends: "Dividend statement",
  sq_interest: "Interest statement",
  sq_portfolio: "Portfolio valuation",
  revolut_crypto: "Crypto statement",
  revolut_crypto_csv: "Crypto export",
  ech0196: "E-tax statement",
  receipt: "Receipt",
  csv: "CSV export",
  xml: "XML document",
  unknown: "Other",
};

/** The status in words, the same for the chip, the filters and the sort order. */
export function statusLabel(f: Pick<FileRow, "status" | "job" | "state">) {
  if (f.state === "archived") return "Kept";
  if (f.job === "queued" || f.job === "running") return "Parsing";
  return f.status === "ok" ? "Reconciled" : f.status === "review" ? "Needs review" : "Failed";
}

const CHIP = {
  Kept: "bg-muted text-muted-foreground",
  Parsing: "bg-muted text-muted-foreground",
  Reconciled: "bg-good/15 text-good-ink",
  "Needs review": "bg-warning/15 text-warning-ink",
  Failed: "bg-critical/15 text-critical-ink",
};

export function StatusChip({ f }: { f: Pick<FileRow, "status" | "job" | "state"> }) {
  const label = statusLabel(f);
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${CHIP[label]}`}>{label}</span>;
}
