"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { day, money } from "@/lib/format";

interface Mini { id: string; booking_date: string; amount: string; counterparty: string | null }

/** Link paybacks (e.g. TWINT from friends) to a shared cost, so spending shows your share. */
export function Reimburse({ id, linked, candidates }: { id: string; linked: Mini[]; candidates: Mini[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const call = (url: string, method: string, body?: object) =>
    start(async () => {
      await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      router.refresh();
    });
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div>
        <h2 className="font-medium">Shared cost</h2>
        <p className="text-sm text-muted-foreground">Link money people paid you back. It then counts against this cost instead of as income.</p>
      </div>
      {linked.length > 0 && (
        <ul className="space-y-1">
          {linked.map((l) => (
            <li key={l.id} className="flex items-center gap-3 text-sm">
              <span className="flex-1 truncate">{day(l.booking_date)} · {l.counterparty}</span>
              <span className="tabular-nums text-good-ink">{money(l.amount)}</span>
              <button disabled={pending} onClick={() => call(`/api/v1/reimbursements/${l.id}`, "DELETE")} className="min-h-11 px-2 text-brand-ink">Unlink</button>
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
                <button disabled={pending} onClick={() => call(`/api/v1/transactions/${id}/reimbursements`, "POST", { incomeId: c.id })} className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm hover:bg-muted">
                  <span className="flex-1 truncate">{day(c.booking_date)} · {c.counterparty}</span>
                  <span className="tabular-nums text-good-ink">{money(c.amount)}</span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        linked.length === 0 && <p className="text-sm text-muted-foreground">No incoming payments within 60 days to link.</p>
      )}
    </section>
  );
}
