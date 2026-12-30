/** The documents table's pure parts: search, filters, sorting and CSV. */
import { KIND, statusLabel, type FileRow } from "../components/doc-meta";

export const GROUPS = ["Bank", "Receipt", "Income", "Tax", "Insurance", "Other"] as const;
export type Group = (typeof GROUPS)[number];

/** Only kinds that have a parser get a group of their own. */
export const groupOf = (kind: string): Group =>
  kind === "receipt" ? "Receipt" : kind === "lohnausweis" ? "Income" : kind === "ech0196" || kind === "pillar3a" ? "Tax" : kind === "visana" || kind === "swica" ? "Insurance" : ["rep", "kk", "dep", "tax", "kk_interest", "cre", "clientis", "valiant", "raiffeisen", "yuh", "camt053", "csv", "sq_dividends", "sq_interest", "sq_portfolio", "revolut_crypto", "revolut_crypto_csv"].includes(kind) ? "Bank" : "Other";

export const kindLabel = (kind: string) => KIND[kind] ?? kind;

export const needsAttention = (f: FileRow) => f.status !== "ok" && f.state !== "archived";

export type SortKey = "name" | "kind" | "status" | "period" | "uploaded" | "read" | "size";
export interface Sort {
  key: SortKey;
  dir: 1 | -1;
}

/** Text sorts ascending first, dates and numbers descending first. */
const FIRST: Record<SortKey, 1 | -1> = { name: 1, kind: 1, status: 1, period: -1, uploaded: -1, read: -1, size: -1 };

/** A click on a header; with `add` (shift) it becomes a further key. */
export function nextSort(sort: Sort[], key: SortKey, add: boolean): Sort[] {
  const old = sort.find((s) => s.key === key);
  const next: Sort = { key, dir: old ? (-old.dir as 1 | -1) : FIRST[key] };
  if (!add) return [next];
  return old ? sort.map((s) => (s.key === key ? next : s)) : [...sort, next];
}

const VALUE: Record<SortKey, (f: FileRow) => string | number> = {
  name: (f) => f.name,
  kind: (f) => kindLabel(f.kind),
  status: statusLabel,
  period: (f) => f.summary?.periodEnd ?? "",
  uploaded: (f) => f.uploaded_at ?? "",
  read: (f) => f.summary?.count ?? -1,
  size: (f) => Number(f.size ?? 0),
};

export function sortFiles(files: FileRow[], sort: Sort[]): FileRow[] {
  return [...files].sort((a, b) => {
    for (const { key, dir } of sort) {
      const x = VALUE[key](a);
      const y = VALUE[key](b);
      const r = typeof x === "number" ? x - (y as number) : x.localeCompare(y as string, "de");
      if (r) return r * dir;
    }
    return 0;
  });
}

export interface Filter {
  words: string[];
  status?: "attention" | "Reconciled" | "Kept";
  group?: Group;
}

export const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Every word must be somewhere in the row. */
export function filterFiles(files: FileRow[], { words, status, group }: Filter): FileRow[] {
  return files.filter((f) => {
    if (status === "attention" ? !needsAttention(f) : status && statusLabel(f) !== status) return false;
    if (group && groupOf(f.kind) !== group) return false;
    const text = [f.name, kindLabel(f.kind), groupOf(f.kind), statusLabel(f), f.summary?.periodStart, f.summary?.periodEnd, f.error].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** A cell that a spreadsheet would run as a formula starts with a quote mark instead. */
const cell = (v: unknown) => `"${String(v ?? "").replace(/^([=+\-@\t\r])/, "'$1").replaceAll('"', '""')}"`;

export function toCsv(files: FileRow[]): string {
  const head = ["Name", "Kind", "Status", "Period start", "Period end", "Uploaded", "Bookings", "Size (bytes)"];
  const rows = files.map((f) => [f.name, kindLabel(f.kind), statusLabel(f), f.summary?.periodStart, f.summary?.periodEnd, f.uploaded_at?.slice(0, 10), f.summary?.count, f.size]);
  return [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}

export const fileSize = (bytes: number | string | undefined) => {
  const n = Number(bytes ?? 0);
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`;
};
