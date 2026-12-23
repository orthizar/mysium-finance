import Link from "next/link";
import { notFound } from "next/navigation";
import { KIND, StatusChip, type FileRow } from "@/components/doc-meta";
import { backend, backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { day, money } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import type { Data } from "@/lib/receipt";
import { PrivateBadge } from "@/components/private-badge";
import { Actions, type DocActions } from "./actions";
import { DeleteDocument } from "./delete";
import { Extraction, type ExtractionData } from "./extraction";
import { Receipt } from "./receipt";
import { Review, type ReviewTxn } from "./review";
import { Reading, Replace, Scan, type ScanInfo } from "./scan";

interface Detail {
  file: { id: string; name: string; kind: string; mime: string; state: string; private?: boolean };
  parse: {
    status: "ok" | "review" | "failed";
    parser_version: string;
    checks: { name: string; expected: number; actual: number; ok: boolean }[];
    pages: { width: number; height: number }[];
    summary: {
      opening?: number;
      closing?: number;
      count?: number;
      proof?: boolean;
      account?: string;
      periodStart?: string;
      periodEnd?: string;
      scan?: ScanInfo & { lines: { date: string; amount: number; text: string; details: string[]; boxes: ReviewTxn["boxes"] }[] };
      replacedBy?: string;
      replaces?: string[];
      unmoved?: { date: string; amount: number; text: string; what: string }[];
    };
    error: string | null;
  } | null;
  transactions: ReviewTxn[];
  parserVersion: string;
  actions?: DocActions;
}

export const metadata = { title: "Document" };

export default async function Document({ params }: { params: Promise<{ id: string }> }) {
  const r = await backend(`/v1/files/${encodeURIComponent((await params).id)}`);
  if (r.status === 404) notFound();
  const d = (await r.json()) as Detail;
  const p = d.parse;
  const receipt = d.file.kind === "receipt" ? await Promise.all([backendJson<Data>(`/v1/files/${d.file.id}/receipt`), categories()]) : undefined;
  const job = (await backendJson<{ files: FileRow[] }>("/v1/files")).files.find((f) => f.id === d.file.id)?.job ?? null;
  const reading = job === "queued" || job === "running";
  const scan = p?.summary.scan;
  const extraction = d.file.mime === "application/pdf" && d.file.state !== "parsed" ? await backendJson<ExtractionData>(`/v1/files/${d.file.id}/extraction`) : undefined;
  // Until it is booked, the reading itself is what is compared with the image.
  const lines: ReviewTxn[] =
    scan && !scan.booked
      ? scan.lines.map((l, i) => ({ id: `line-${i}`, booking_date: l.date, amount: String(l.amount), text: [l.text, ...l.details].join(" · "), counterparty: null, category_hint: null, boxes: l.boxes }))
      : d.transactions;
  return (
    <div className="space-y-4">
      <Link href="/documents" className="inline-flex min-h-11 items-center text-sm text-brand-ink">← Documents</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{KIND[d.file.kind] ?? d.file.kind}</h1>
        {isPrivate(d.file) && <PrivateBadge />}
        {(p || d.file.state === "archived") && <StatusChip f={{ status: p?.status ?? null, job, state: d.file.state }} />}
      </div>
      <p className="break-all text-xs text-muted-foreground">
        {d.file.name}
        {p && ` · parser ${p.parser_version}${p.parser_version !== d.parserVersion ? " (outdated)" : ""}`}
      </p>
      {reading && <Reading />}
      {p?.error && <p className="rounded-lg bg-warning/15 p-3 text-sm">{p.error}</p>}
      {p?.summary.replacedBy && (
        <Link href={`/documents/${p.summary.replacedBy}`} className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
          Open the original
        </Link>
      )}
      {!!p?.summary.unmoved?.length && (
        <section className="rounded-lg bg-warning/15 p-3 text-sm">
          <h2 className="font-medium">Not carried over from the scan</h2>
          <p>Date and amount did not name one booking. Set these again by hand.</p>
          <ul className="mt-1 list-disc pl-5">
            {p.summary.unmoved.map((u, i) => (
              <li key={i} className="break-words">
                {u.what}: {day(u.date)} · {money(u.amount)} · {u.text}
              </li>
            ))}
          </ul>
        </section>
      )}
      {p && p.checks.length > 0 && (
        <ul className="grid gap-1 text-sm">
          {p.checks.map((c, i) => (
            <li key={`${i}-${c.name}`} className={c.ok ? "text-good-ink" : "text-critical-ink"}>
              {c.ok ? "✓" : "✗"} {c.name}
              {!c.ok && ` — expected ${money(c.expected)}, parsed ${money(c.actual)}`}
            </li>
          ))}
        </ul>
      )}
      {receipt && <Receipt fileId={d.file.id} data={receipt[0]} categories={receipt[1].categories} />}
      {extraction && <Extraction fileId={d.file.id} data={extraction} />}
      {d.actions && <Actions fileId={d.file.id} actions={d.actions} />}
      {!!p?.summary.replaces?.length && !reading && <Replace fileId={d.file.id} scans={p.summary.replaces} />}
      {p && scan && !reading && (
        <Scan fileId={d.file.id} scan={scan} account={p.summary.account ?? ""} period={[p.summary.periodStart, p.summary.periodEnd]} opening={p.summary.opening ?? 0} closing={p.summary.closing ?? 0} />
      )}
      <Review fileId={d.file.id} pages={p?.pages ?? []} txns={lines} mime={d.file.mime} full={!!scan} />
      <DeleteDocument id={d.file.id} name={d.file.name} />
    </div>
  );
}
