import Link from "next/link";
import { notFound } from "next/navigation";
import { KIND, StatusChip } from "@/components/doc-meta";
import { backend } from "@/lib/api";
import { money } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import { PrivateBadge } from "@/components/private-badge";
import { Actions, type DocActions } from "./actions";
import { DeleteDocument } from "./delete";
import { Review, type ReviewTxn } from "./review";

interface Detail {
  file: { id: string; name: string; kind: string; mime: string; state: string; private?: boolean };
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
  actions?: DocActions;
}

export const metadata = { title: "Document" };

export default async function Document({ params }: { params: Promise<{ id: string }> }) {
  const r = await backend(`/v1/files/${encodeURIComponent((await params).id)}`);
  if (r.status === 404) notFound();
  const d = (await r.json()) as Detail;
  const p = d.parse;
  return (
    <div className="space-y-4">
      <Link href="/documents" className="inline-flex min-h-11 items-center text-sm text-brand-ink">← Documents</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{KIND[d.file.kind] ?? d.file.kind}</h1>
        {isPrivate(d.file) && <PrivateBadge />}
        {(p || d.file.state === "archived") && <StatusChip f={{ status: p?.status ?? null, job: null, state: d.file.state }} />}
      </div>
      <p className="break-all text-xs text-muted-foreground">
        {d.file.name}
        {p && ` · parser ${p.parser_version}${p.parser_version !== d.parserVersion ? " (outdated)" : ""}`}
      </p>
      {p?.error && <p className="rounded-lg bg-warning/15 p-3 text-sm">{p.error}</p>}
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
      {d.actions && <Actions fileId={d.file.id} actions={d.actions} />}
      <Review fileId={d.file.id} pages={p?.pages ?? []} txns={d.transactions} mime={d.file.mime} />
      <DeleteDocument id={d.file.id} name={d.file.name} />
    </div>
  );
}
