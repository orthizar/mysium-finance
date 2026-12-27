"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";
import { day, money } from "@/lib/format";

interface Mini { id: string; booking_date: string; amount: string; currency: string; counterparty: string | null }

/** Link paybacks (e.g. TWINT from friends) to a shared cost, so spending shows your share. */
export function Reimburse({ id, linked, candidates }: { id: string; linked: Mini[]; candidates: Mini[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const send = (method: string, path: string, body?: object) =>
    start(async () => {
      setError(undefined);
      const r = await call(method, path, body);
      if (!r.ok) return setError(saveError(r));
      router.refresh();
    });
  return (
    <Section title="Shared cost" className="space-y-3">
      <p className="text-sm text-muted-foreground">Link money people paid you back. It then counts against this cost instead of as income.</p>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      {linked.length > 0 && (
        <ul className="space-y-1">
          {linked.map((l) => (
            <li key={l.id} className="flex items-center gap-3 text-sm">
              <span className="flex-1 truncate">{day(l.booking_date)} · {l.counterparty}</span>
              <span className="tabular-nums text-good-ink">{money(l.amount, false, l.currency)}</span>
              <Button variant="ghost" disabled={pending} onClick={() => send("DELETE", `/reimbursements/${l.id}`)}>Unlink</Button>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 ? (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 text-sm text-brand-ink">Link a payback ({candidates.length} candidates in the next 60 days)</summary>
          <ul className="mt-1 space-y-1">
            {candidates.map((c) => (
              <li key={c.id}>
                <button disabled={pending} onClick={() => send("POST", `/transactions/${id}/reimbursements`, { incomeId: c.id })} className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm hover:bg-muted">
                  <span className="flex-1 truncate">{day(c.booking_date)} · {c.counterparty}</span>
                  <span className="tabular-nums text-good-ink">{money(c.amount, false, c.currency)}</span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        linked.length === 0 && <p className="text-sm text-muted-foreground">No incoming payments within 60 days to link.</p>
      )}
    </Section>
  );
}
