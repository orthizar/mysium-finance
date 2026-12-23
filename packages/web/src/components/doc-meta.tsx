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
}

export const KIND: Record<string, string> = {
  rep: "Account statement",
  kk: "Card bill",
  dep: "Fund trade",
  tax: "Interest & fees",
  kk_interest: "Card interest",
  cre: "Credit advice",
  lohnausweis: "Salary certificate",
  camt053: "Account statement (camt.053)",
  receipt: "Receipt",
  csv: "CSV export",
  xml: "XML document",
  unknown: "Other",
};

export function StatusChip({ f }: { f: Pick<FileRow, "status" | "job" | "state"> }) {
  const [label, cls] =
    f.state === "archived"
      ? ["Kept", "bg-muted text-muted-foreground"]
      : f.job === "queued" || f.job === "running"
      ? ["Parsing", "bg-muted text-muted-foreground"]
      : f.status === "ok"
        ? ["Reconciled", "bg-good/15 text-good-ink"]
        : f.status === "review"
          ? ["Needs review", "bg-warning/15 text-warning-ink"]
          : ["Failed", "bg-critical/15 text-critical-ink"];
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{label}</span>;
}

