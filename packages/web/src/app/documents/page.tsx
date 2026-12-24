import Link from "next/link";
import { backendJson } from "@/lib/api";
import { KIND, StatusChip, type FileRow } from "@/components/doc-meta";
import { buttonClass } from "@/components/ui/button";
import { day } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import { PrivateBadge } from "@/components/private-badge";
import { ReadScans } from "./read-scans";

export const metadata = { title: "Documents" };

export default async function Documents({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams;
  const { files } = await backendJson<{ files: FileRow[] }>("/v1/files");
  const review = files.filter((f) => f.status !== "ok" && f.state !== "archived");
  const list = show === "review" ? review : files;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Documents</h1>
        <div className="flex items-center gap-4">
          <Link href="/settings/accounts" className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
            Accounts
          </Link>
          <Link href="/upload" className={buttonClass({ variant: "primary" })}>
            Upload
          </Link>
        </div>
      </div>
      <div className="flex gap-2 text-sm">
        <Link href="/documents" aria-current={show !== "review" ? "page" : undefined} className="inline-flex min-h-11 items-center rounded-full border border-border px-4 aria-[current=page]:bg-muted">
          All {files.length}
        </Link>
        <Link href="/documents?show=review" aria-current={show === "review" ? "page" : undefined} className="inline-flex min-h-11 items-center rounded-full border border-border px-4 aria-[current=page]:bg-muted">
          Needs review {review.length}
        </Link>
      </div>
      {review.length > 0 && <ReadScans />}
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {list.map((f) => (
          <li key={f.id}>
            <Link href={`/documents/${f.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-muted">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {KIND[f.kind] ?? f.kind}
                  {f.summary?.periodEnd ? ` · ${day(f.summary.periodStart ?? f.summary.periodEnd)}–${day(f.summary.periodEnd)}` : ""}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {f.summary?.ocr ? "Scan · " : ""}
                  {f.summary?.count != null ? `${f.summary.count} bookings · ` : ""}
                  {f.name}
                </p>
                {f.error && <p className="truncate text-xs text-muted-foreground">{f.error}</p>}
              </div>
              {isPrivate(f) && <PrivateBadge />}
              <StatusChip f={f} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
