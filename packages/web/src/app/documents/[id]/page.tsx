import Link from "next/link";
import { notFound } from "next/navigation";
import { KIND, StatusChip } from "@/components/doc-meta";
import { backend, backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import type { Data } from "@/lib/receipt";
import { money } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import { PrivateBadge } from "@/components/private-badge";
import { Receipt } from "./receipt";
import { Review, type ReviewTxn } from "./review";

interface Detail {
  file: { id: string; name: string; kind: string; mime: string; private?: boolean };
  parse: {
    status: "ok" | "review" | "failed";
    parser_version: string;
    checks: { name: string; expected: number; actual: number; ok: boolean }[];
    pages: { width: number; height: number }[];
    summary: { opening?: number; closing?: number; count?: number; proof?: boolean };
    error: string | null;
  } | null;
  transactions: ReviewTxn[];
  parserVersion: string;
}

export const metadata = { title: "Document" };

export default async function Document({ params }: { params: Promise<{ id: string }> }) {
  const r = await backend(`/v1/files/${encodeURIComponent((await params).id)}`);
  if (r.status === 404) notFound();
  const d = (await r.json()) as Detail;
  const p = d.parse;
  const receipt = d.file.kind === "receipt" ? await Promise.all([backendJson<Data>(`/v1/files/${d.file.id}/receipt`), categories()]) : undefined;
  return (
    <div className="space-y-4">
      <Link href="/documents" className="text-sm text-brand-ink">← Documents</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{KIND[d.file.kind] ?? d.file.kind}</h1>
        {isPrivate(d.file) && <PrivateBadge />}
        {p && <StatusChip f={{ status: p.status, job: null }} />}
      </div>
      <p className="break-all text-xs text-muted-foreground">
        {d.file.name}
        {p && ` · parser ${p.parser_version}${p.parser_version !== d.parserVersion ? " (outdated)" : ""}`}
      </p>
      {p?.error && <p className="rounded-lg bg-warning/15 p-3 text-sm">{p.error}</p>}
      {p && p.checks.length > 0 && (
        <ul className="grid gap-1 text-sm">
          {p.checks.map((c, i) => (
            <li key={`${i}-${c.name}`} className={c.ok ? "text-good" : "text-critical"}>
              {c.ok ? "✓" : "✗"} {c.name}
              {!c.ok && ` — expected ${money(c.expected)}, parsed ${money(c.actual)}`}
            </li>
          ))}
        </ul>
      )}
      {receipt && <Receipt fileId={d.file.id} data={receipt[0]} categories={receipt[1].categories} />}
      <Review fileId={d.file.id} pages={p?.pages ?? []} txns={d.transactions} mime={d.file.mime} />
    </div>
  );
}
