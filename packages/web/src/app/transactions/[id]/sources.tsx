"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";
import { day, money } from "@/lib/format";
import { FROM_FILE, HELD_TEXT, SOURCE_LABEL, type Held, type SourceRow } from "@/lib/sources";

interface Line { id: string; booking_date: string; amount: string; text: string; counterparty: string | null }

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Zurich" });
const inCurrency = (s: SourceRow) => (s.currency === "CHF" ? money(s.amount) : `${s.currency} ${(Math.abs(Number(s.amount)) / 100).toFixed(2)}`);

/** What each source recorded, where they differ, and what the person can do about their phone's entry. */
export function Sources({ booking, sources, merge, held, unconfirmed }: { booking: { id: string; amount: string; date: string }; sources: SourceRow[]; merge: Line[]; held: Held | null; unconfirmed: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [doomed, setDoomed] = useState<SourceRow>();
  const send = (method: string, path: string, body?: object, then?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await call(method, path, body);
      if (!r.ok) return setError(saveError(r));
      setDoomed(undefined);
      // The phone's own booking is replaced by a statement line, or gone: its page no longer exists.
      if (then) then();
      else router.refresh();
    });
  const away = () => router.replace("/transactions");
  const mine = sources.find((s) => s.mine && (s.kind === "wallet" || s.kind === "notification"));

  return (
    <Section title="Sources" className="space-y-3">
      {held && <p className="rounded-lg bg-warning/15 p-3 text-sm">{HELD_TEXT[held]}</p>}
      {unconfirmed && !held && <p className="text-sm text-muted-foreground">Unconfirmed: no statement lists this payment yet. It already counts in your spending.</p>}
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      <ul className="divide-y divide-border">
        {sources.map((s) => {
          const differs = [s.amount !== booking.amount || s.currency !== "CHF" ? "amount" : "", s.date.slice(0, 10) !== booking.date.slice(0, 10) ? "date" : ""].filter(Boolean);
          return (
            <li key={s.id} className="py-2 text-sm">
              <div className="flex items-baseline gap-3">
                <span className="flex-1 font-medium">{SOURCE_LABEL[s.kind] ?? s.kind}</span>
                <span className="tabular-nums">{inCurrency(s)}</span>
              </div>
              <p className="break-words text-muted-foreground">
                {[s.merchant, `${FROM_FILE.includes(s.kind) ? "booked " : ""}${day(s.date)}${s.occurred_at ? `, ${time(s.occurred_at)}` : ""}`, s.purchase_date && s.purchase_date !== s.date ? `bought ${day(s.purchase_date)}` : "", s.card].filter(Boolean).join(" · ")}
              </p>
              {differs.length > 0 && <p className="text-muted-foreground">Differs from the booking in {differs.join(" and ")}.</p>}
              {s.file_id && (
                <Link href={`/documents/${s.file_id}`} className="inline-flex min-h-11 items-center text-brand-ink">
                  Show in the document
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {mine && unconfirmed && (
        <>
          {merge.length > 0 && (
            <details open={held === "duplicate"}>
              <summary className="min-h-11 cursor-pointer py-2 text-sm text-brand-ink">It is a statement line ({merge.length})</summary>
              <ul className="space-y-1">
                {merge.map((l) => (
                  <li key={l.id}>
                    <button disabled={pending} onClick={() => send("POST", `/sources/${mine.id}/merge`, { transactionId: l.id }, () => router.replace(`/transactions/${l.id}`))} className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm hover:bg-muted">
                      <span className="flex-1 truncate">
                        {day(l.booking_date)} · {l.counterparty || l.text}
                      </span>
                      <span className="tabular-nums">{money(l.amount)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            {held && held !== "foreign" && (
              <Button disabled={pending} onClick={() => send("POST", `/sources/${mine.id}/keep`)}>
                Keep and count it
              </Button>
            )}
            <Button disabled={pending} variant="ghost" className="text-critical-ink!" onClick={() => setDoomed(mine)}>
              Delete
            </Button>
          </div>
        </>
      )}
      {mine && !unconfirmed && (
        <Button disabled={pending} onClick={() => send("POST", `/sources/${mine.id}/split`)}>
          Not the same payment: split
        </Button>
      )}
      <ConfirmDialog open={!!doomed} busy={pending} danger title="Delete this payment?" confirmLabel="Delete" onConfirm={() => doomed && send("DELETE", `/sources/${doomed.id}`, undefined, away)} onCancel={() => setDoomed(undefined)}>
        <p>What your phone sent is removed, and is not recorded again.</p>
      </ConfirmDialog>
    </Section>
  );
}
