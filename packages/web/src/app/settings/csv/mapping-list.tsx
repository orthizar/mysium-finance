"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import type { Mapping } from "@/lib/csv-mapping";

export function MappingList({ mappings }: { mappings: Mapping[] }) {
  const router = useRouter();
  const [doomed, setDoomed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function remove() {
    if (doomed === undefined) return;
    setBusy(true);
    setError(undefined);
    const r = await call("DELETE", `/csv-mappings?name=${encodeURIComponent(doomed)}`);
    setBusy(false);
    setDoomed(undefined);
    if (r.ok) router.refresh();
    else setError(r.status === 401 ? "You are signed out. Reload the page and sign in again." : "The mapping could not be removed. Try again.");
  }

  return (
    <>
      <p role="alert" className="text-sm text-critical">
        {error}
      </p>
      {mappings.length === 0 ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">No mappings yet. CSV uploads are kept for review until one exists.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {mappings.map((m) => (
            <li key={m.name} className="flex flex-wrap items-center gap-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words font-medium">{m.name}</p>
                <p className="break-all text-xs text-muted-foreground">{m.account}</p>
              </div>
              <Link href={`/settings/csv?edit=${encodeURIComponent(m.name)}`} aria-label={`Edit ${m.name}`} className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm">
                Edit
              </Link>
              <button type="button" onClick={() => setDoomed(m.name)} aria-label={`Delete ${m.name}`} className="min-h-11 rounded-lg px-3 text-sm text-critical">
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={doomed !== undefined} title="Delete this mapping?" confirmLabel="Delete mapping" danger busy={busy} onConfirm={remove} onCancel={() => setDoomed(undefined)}>
        <p>“{doomed}” is removed. Bookings already imported stay. New exports of this account are kept for review until you add a mapping again.</p>
      </ConfirmDialog>
    </>
  );
}
