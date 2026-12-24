"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { Button, buttonClass } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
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
      <p role="alert" className="text-sm text-critical-ink empty:hidden">
        {error}
      </p>
      {mappings.length === 0 ? (
        <Section className="text-sm text-muted-foreground">No mappings yet. CSV uploads are kept for review until one exists.</Section>
      ) : (
        <Section inset="list" aria-label="Mappings">
          <ul className="divide-y divide-border">
          {mappings.map((m) => (
            <li key={m.name} className="flex flex-wrap items-center gap-2 py-3">
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words font-medium">{m.name}</p>
                <p className="break-all text-xs text-muted-foreground">{m.account}</p>
              </div>
              <Link href={`/settings/csv?edit=${encodeURIComponent(m.name)}`} aria-label={`Edit ${m.name}`} className={buttonClass()}>
                Edit
              </Link>
              <Button variant="ghost" onClick={() => setDoomed(m.name)} aria-label={`Delete ${m.name}`} className="text-critical-ink!">
                Delete
              </Button>
            </li>
          ))}
          </ul>
        </Section>
      )}
      <ConfirmDialog open={doomed !== undefined} title="Delete this mapping?" confirmLabel="Delete mapping" danger busy={busy} onConfirm={remove} onCancel={() => setDoomed(undefined)}>
        <p>“{doomed}” is removed. Bookings already imported stay. New exports of this account are kept for review until you add a mapping again.</p>
      </ConfirmDialog>
    </>
  );
}
