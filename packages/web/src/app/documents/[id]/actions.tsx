"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { KIND } from "@/components/doc-meta";
import { call } from "@/lib/call";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";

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
    <>
      {(actions.classify.length > 0 || actions.archive || actions.unarchive) && (
        <Section title="What is this?" className="space-y-3">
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
                <select required value={parser} onChange={(e) => setParser(e.target.value)} className="min-h-11 w-full rounded-lg border border-input bg-card px-3 text-base">
                  <option value="">Choose a document type</option>
                  {actions.classify.map((c) => (
                    <option key={c.id} value={c.id}>
                      {KIND[c.kind] ?? c.kind}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" variant="primary" disabled={disabled || !parser}>
                Read as this
              </Button>
            </form>
          )}
          {actions.archive && (
            <Button disabled={disabled} onClick={() => run("archive", undefined, "Kept as a document.")} className="w-full sm:w-auto">
              Keep as document
            </Button>
          )}
          {actions.unarchive && (
            <Button disabled={disabled} onClick={() => run("unarchive", undefined, "Back in review. Reload in a moment to see the result.")} className="w-full sm:w-auto">
              Move back to review
            </Button>
          )}
        </Section>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {message}
      </p>
    </>
  );
}
