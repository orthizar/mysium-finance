"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call } from "@/lib/call";
import { day, money } from "@/lib/format";

export interface ExtractionData {
  canRead: "yes" | "not_configured" | "not_unknown" | "not_parsed" | "not_allowed";
  job: "queued" | "running" | "done" | "failed" | null;
  destination: string | null;
  suggestion: null | {
    opening: number;
    closing: number;
    currency: string;
    bookings: { date: string | null; amount: number; text: string }[];
    checks: { name: string; expected: number; actual: number; ok: boolean }[];
    reconciled: boolean;
    model: string;
  };
}

/** What a model reads in a PDF no parser knows. To look at only: there is no way to book it. */
export function Extraction({ fileId, data }: { fileId: string; data: ExtractionData }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pending = data.job === "queued" || data.job === "running";
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [pending, router]);
  if (data.canRead === "not_configured" || data.canRead === "not_unknown") return null;
  const s = data.suggestion;
  const ask = async () => {
    setBusy(true);
    setError(undefined);
    const r = await call("POST", `/files/${encodeURIComponent(fileId)}/extraction`);
    setBusy(false);
    if (!r.ok) setError(r.status === 401 ? "You are signed out." : "That did not work. Reload the page and try again.");
    router.refresh();
  };
  return (
    <section aria-label="Model suggestion" className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="font-medium">No parser knows this layout</h2>
      {data.canRead === "not_allowed" && <p className="text-muted-foreground">Model processing is not switched on for this document (Settings, Household).</p>}
      {data.canRead === "yes" && (
        <>
          <p className="break-words text-muted-foreground">A model can suggest what it contains. This sends the document&apos;s text to {data.destination}.</p>
          <button type="button" disabled={busy || pending} onClick={ask} className="min-h-11 rounded-lg border border-border px-4 disabled:opacity-60">
            {s ? "Ask again" : "Suggest what is in it"}
          </button>
        </>
      )}
      {pending && <p role="status">Asking the model…</p>}
      {data.job === "failed" && <p className="text-critical-ink">The model gave no usable answer.</p>}
      {error && <p role="alert" className="text-critical-ink">{error}</p>}
      {s && s.bookings.length === 0 && <p>{s.model} found no account statement in this document.</p>}
      {s && s.bookings.length > 0 && (
        <>
          <p className="rounded-lg bg-warning/15 p-3">
            Suggested by {s.model}. Nothing is booked. {s.reconciled ? "The figures add up and are printed in the document; dates and texts may still be wrong." : "The figures do not check out."}
          </p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Opening balance</dt>
            <dd className="tabular-nums">{money(s.opening)}</dd>
            <dt className="text-muted-foreground">Closing balance</dt>
            <dd className="tabular-nums">{money(s.closing)}</dd>
            <dt className="text-muted-foreground">Currency</dt>
            <dd>{s.currency}</dd>
          </dl>
          <ul className="grid gap-1">
            {s.checks.map((c) => (
              <li key={c.name} className={c.ok ? "text-good-ink" : "text-critical-ink"}>
                {c.ok ? "✓" : "✗"} {c.name}
              </li>
            ))}
          </ul>
          <ul className="divide-y divide-border">
            {s.bookings.map((b, i) => (
              <li key={i} className="flex items-start gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words">{b.text}</p>
                  <p className="text-xs text-muted-foreground">{b.date ? day(b.date) : "no date read"}</p>
                </div>
                <span className="shrink-0 tabular-nums">{money(b.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
