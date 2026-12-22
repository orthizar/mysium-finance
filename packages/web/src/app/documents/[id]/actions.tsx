"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { KIND } from "@/components/doc-meta";
import { call } from "@/lib/call";

export interface DocActions {
  classify: { id: string; kind: string }[];
  archive: boolean;
  unarchive: boolean;
}

/** The review inbox actions (RFC 0004): say what a document is, or keep it without bookings. */
export function Actions({ fileId, actions }: { fileId: string; actions: DocActions }) {
  const router = useRouter();
  const [parser, setParser] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const disabled = busy || pending;

  const run = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    setMessage("");
    const r = await call("POST", `/files/${encodeURIComponent(fileId)}/${path}`, body);
    setBusy(false);
    setMessage(r.ok ? done : r.status === 401 ? "You are signed out. Reload to sign in again." : r.code === "already_parsed" ? "This document has been booked in the meantime." : "That did not work. Please try again.");
    if (r.ok || r.status === 409) startTransition(() => router.refresh());
  };

  return (
    <section aria-label="Review actions" className="space-y-2">
      {(actions.classify.length > 0 || actions.archive || actions.unarchive) && (
        <div className="space-y-3 rounded-xl border border-border bg-card p-4">
          {actions.classify.length > 0 && (
            <form
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                run("classify", { parser }, "Reading it again. Reload in a moment to see the result.");
              }}
            >
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
                This is a …
                <select required value={parser} onChange={(e) => setParser(e.target.value)} className="min-h-11 w-full rounded-lg border border-border bg-card px-3 text-base">
                  <option value="">Choose a document type</option>
                  {actions.classify.map((c) => (
                    <option key={c.id} value={c.id}>
                      {KIND[c.kind] ?? c.kind}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={disabled || !parser} className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60">
                Read again
              </button>
            </form>
          )}
          {actions.archive && (
            <button type="button" disabled={disabled} onClick={() => run("archive", undefined, "Kept as a document.")} className="min-h-11 w-full rounded-lg border border-border px-4 text-sm disabled:opacity-60 sm:w-auto">
              Keep as document
            </button>
          )}
          {actions.unarchive && (
            <button type="button" disabled={disabled} onClick={() => run("unarchive", undefined, "Back in review. Reload in a moment to see the result.")} className="min-h-11 w-full rounded-lg border border-border px-4 text-sm disabled:opacity-60 sm:w-auto">
              Move back to review
            </button>
          )}
        </div>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {message}
      </p>
    </section>
  );
}
