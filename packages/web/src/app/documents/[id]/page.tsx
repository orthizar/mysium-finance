import Link from "next/link";
import { notFound } from "next/navigation";
import { KIND, StatusChip, type FileRow } from "@/components/doc-meta";
import { PrivateBadge } from "@/components/private-badge";
import { Page, PageHeader } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { Stat, Stats } from "@/components/ui/stat";
import { backend, backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { checkCurrency, checkFigure, countingNote, fieldItems, type Fields } from "@/lib/document-page";
import { fileSize } from "@/lib/documents-table";
import { day, money } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import type { Data } from "@/lib/receipt";
import { Actions, type DocActions } from "./actions";
import { AllTime } from "./all-time";
import { Trades, type Trade } from "./trades";
import { DeleteDocument } from "./delete";
import { Extraction, type ExtractionData } from "./extraction";
import { Receipt } from "./receipt";
import { Reread } from "./reread";
import { Reading, Replace, Scan, type ScanInfo } from "./scan";
import { Sharing } from "./sharing";
import { DocumentView, type Box, type Item } from "./view";

interface Txn {
  id: string;
  booking_date: string;
  amount: string;
  currency?: string;
  text: string;
  counterparty: string | null;
  category_hint: string | null;
  boxes: Box[];
}

interface Detail {
  file: { id: string; name: string; kind: string; mime: string; state: string; size?: number | string; uploaded_at?: string; private?: boolean; all_time?: boolean };
  parse: {
    status: "ok" | "review" | "failed";
    parser_version: string;
    checks: { name: string; expected: number; actual: number; unit?: "money" | "count"; ok: boolean; kind?: "total" | "field" }[];
    pages: { width: number; height: number }[];
    summary: {
      kind?: string;
      opening?: number;
      closing?: number;
      /** Of the statement, when it is not in francs. */
      currency?: string;
      count?: number;
      proof?: boolean;
      account?: string | null;
      periodStart?: string;
      periodEnd?: string;
      scan?: ScanInfo & { lines: { date: string; amount: number; text: string; details: string[]; boxes: Box[] }[] };
      replacedBy?: string;
      replaces?: string[];
      unmoved?: { date: string; amount: number; text: string; what: string }[];
      /** Evidence (a certificate): what was read, and where. */
      fields?: Fields;
      boxes?: { label: string; box: Box }[];
    };
    error: string | null;
  } | null;
  transactions: Txn[];
  trades?: Trade[];
  parserVersion: string;
  actions?: DocActions;
  privacy?: "make-shared" | "make-private" | null;
}

export const metadata = { title: "Document" };

export default async function Document({ params }: { params: Promise<{ id: string }> }) {
  const r = await backend(`/v1/files/${encodeURIComponent((await params).id)}`);
  if (r.status === 404) notFound();
  if (!r.ok) throw new Error(`backend /v1/files/:id: HTTP ${r.status}`);
  const d = (await r.json()) as Detail;
  const p = d.parse;
  const isReceipt = d.file.kind === "receipt";
  const receipt = isReceipt ? await Promise.all([backendJson<Data>(`/v1/files/${d.file.id}/receipt`), categories()]) : undefined;
  const job = (await backendJson<{ files: FileRow[] }>("/v1/files")).files.find((f) => f.id === d.file.id)?.job ?? null;
  const reading = job === "queued" || job === "running";
  const scan = p?.summary?.scan;
  const archived = d.file.state === "archived";
  const extraction = d.file.mime === "application/pdf" && d.file.state !== "parsed" ? await backendJson<ExtractionData>(`/v1/files/${d.file.id}/extraction`) : undefined;

  // Until it is booked, the reading itself is what is compared with the image.
  const lines: Txn[] =
    scan && !scan.booked
      ? scan.lines.map((l, i) => ({ id: `line-${i}`, booking_date: l.date, amount: String(l.amount), text: [l.text, ...l.details].join(" · "), counterparty: null, category_hint: null, boxes: l.boxes }))
      : d.transactions;
  const s = p?.summary;
  const fields = s?.fields;
  const items: Item[] = fields
    ? fieldItems(fields, s.boxes ?? [])
    : lines.map((t) => ({
        id: t.id,
        title: t.counterparty || t.text,
        sub: [day(t.booking_date), t.text, t.category_hint].filter(Boolean).join(" · "),
        value: money(t.amount, false, t.currency ?? s?.currency),
        moneyIn: Number(t.amount) > 0,
        boxes: t.boxes,
      }));
  const listTitle = isReceipt ? undefined : fields ? "Fields" : scan && !scan.booked ? "Lines read" : "Bookings";
  // The scan panel states these itself.
  const headline = !scan && s && s.closing !== undefined && s.periodEnd;
  const failedChecks = p?.checks.some((c) => !c.ok);
  const attention = !reading && !archived && p && p.status !== "ok";

  return (
    <Page>
      <PageHeader
        title={KIND[d.file.kind] ?? d.file.kind}
        above={
          <Link href="/documents" className="inline-flex min-h-11 items-center text-sm text-brand-ink">
            ← Documents
          </Link>
        }
      >
        <div className="flex items-center gap-2">
          {isPrivate(d.file) && <PrivateBadge />}
          {(p || archived || reading) && <StatusChip f={{ status: p?.status ?? null, job, state: d.file.state }} />}
        </div>
      </PageHeader>
      {reading && <Reading />}
      {attention && (
        <div role="status" className="space-y-1 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm break-words">
          <p className="font-semibold">{p.status === "failed" ? "This document could not be read." : failedChecks ? "It does not reconcile with its own totals." : "This document needs you."}</p>
          {p.error && <p>{p.error}</p>}
          {!d.transactions.length && !isReceipt && <p>No bookings were created from it.</p>}
          {p.status === "failed" && <p>Take a photo flat and in good light, or upload the PDF from your bank.</p>}
        </div>
      )}
      <DocumentView
        fileId={d.file.id}
        pages={p?.pages ?? []}
        mime={d.file.mime}
        items={items}
        listTitle={listTitle}
        full={!!scan}
        before={
          <>
            {headline && (
              <Section>
                <Stats>
                  <Stat size="hero" label={s.kind === "card" ? "Bill total" : "Closing balance"} value={money(s.closing, false, s.currency)} />
                </Stats>
                <Stats className="mt-4 grid-cols-2">
                  <Stat label="Period" value={<span className="text-base">{`${day(s.periodStart ?? s.periodEnd!)} – ${day(s.periodEnd!)}`}</span>} />
                  <Stat label="Opening balance" value={<span className="text-base">{money(s.opening, false, s.currency)}</span>} />
                  {s.account && <Stat className="col-span-2" label="Account" value={<span className="text-base break-all">{s.account}</span>} />}
                </Stats>
              </Section>
            )}
            {p && p.checks.length > 0 && (
              <Section title="Checks">
                <ul className="space-y-2 text-sm">
                  {p.checks.map((c, i) => (
                    <li key={`${i}-${c.name}`} className="flex gap-2">
                      <span aria-hidden className={c.ok ? "text-good-ink" : "text-critical-ink"}>
                        {c.ok ? "✓" : "✗"}
                      </span>
                      <span className="min-w-0 break-words">
                        <span className="sr-only">{c.ok ? "Passed: " : "Failed: "}</span>
                        {c.name}
                        {!c.ok && <span className="block text-critical-ink">{`expected ${checkFigure(c, c.expected, checkCurrency(c.name, s?.currency))}, read ${checkFigure(c, c.actual, checkCurrency(c.name, s?.currency))}`}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {!!s?.unmoved?.length && (
              <Section title="Not carried over from the scan" className="text-sm">
                <p>Date and amount did not name one booking. Set these again by hand.</p>
                <ul className="mt-1 list-disc pl-5">
                  {s.unmoved.map((u, i) => (
                    <li key={i} className="break-words">
                      {u.what}: {day(u.date)} · {money(u.amount, false, s.currency)} · {u.text}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {s && scan && !reading && <Scan fileId={d.file.id} scan={scan} account={s.account ?? ""} period={[s.periodStart, s.periodEnd]} opening={s.opening ?? 0} closing={s.closing ?? 0} currency={s.currency} />}
            {!!s?.replaces?.length && !reading && <Replace fileId={d.file.id} scans={s.replaces} />}
            {d.file.kind === "revolut_crypto_csv" && (
              <Section title="All-time export" className="text-sm">
                <AllTime fileId={d.file.id} allTime={!!d.file.all_time} />
              </Section>
            )}
            {!!d.trades?.length && <Trades trades={d.trades} />}
            {receipt && <Receipt fileId={d.file.id} data={receipt[0]} categories={receipt[1].categories} />}
            {extraction && <Extraction fileId={d.file.id} data={extraction} />}
            {d.actions && <Actions fileId={d.file.id} actions={d.actions} />}
          </>
        }
        after={
          <>
            {d.privacy && (
              <Section title="Who sees it" className="text-sm">
                <Sharing fileId={d.file.id} action={d.privacy} />
              </Section>
            )}
            <Section title="How it counts" className="text-sm">
              <p className="text-muted-foreground">{countingNote({ kind: d.file.kind, archived, evidence: !!fields, booked: d.transactions.length })}</p>
              {s?.replacedBy && (
                <Link href={`/documents/${s.replacedBy}`} className="inline-flex min-h-11 items-center text-brand-ink underline">
                  Open the original
                </Link>
              )}
            </Section>
            <Section className="space-y-3">
              <details>
                <summary className="min-h-11 cursor-pointer py-2.5 text-base font-semibold">File details</summary>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">File</dt>
                  <dd className="break-all">{d.file.name}</dd>
                  {d.file.uploaded_at && (
                    <>
                      <dt className="text-muted-foreground">Uploaded</dt>
                      <dd>{day(d.file.uploaded_at)}</dd>
                    </>
                  )}
                  {d.file.size !== undefined && (
                    <>
                      <dt className="text-muted-foreground">Size</dt>
                      <dd>{fileSize(d.file.size)}</dd>
                    </>
                  )}
                  {p && (
                    <>
                      <dt className="text-muted-foreground">Parser version</dt>
                      <dd className="break-all">
                        {p.parser_version}
                        {p.parser_version !== d.parserVersion && " (outdated)"}
                      </dd>
                    </>
                  )}
                </dl>
              </details>
              {!archived && !reading && <Reread fileId={d.file.id} scanBooked={!!scan?.booked} />}
              <DeleteDocument id={d.file.id} name={d.file.name} />
            </Section>
          </>
        }
      />
    </Page>
  );
}
