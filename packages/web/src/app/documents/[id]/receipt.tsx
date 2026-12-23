"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Category } from "@/lib/categories";
import { call } from "@/lib/call";
import { day, money } from "@/lib/format";
import { CANNOT_READ, receiptError, toRappen, toText, type Data } from "@/lib/receipt";

const field = "min-h-11 min-w-0 rounded-lg border border-input bg-card px-2 text-base";
const button = "min-h-11 rounded-lg border border-border px-4 text-sm disabled:opacity-60";

type Send = (method: string, path: string, body?: unknown) => void;

/** Read a receipt photo, check it, and split a booking's spending by it. Nothing counts until "Apply split". */
export function Receipt({ fileId, data, categories }: { fileId: string; data: Data; categories: Category[] }) {
  const r = data.receipt;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  /** A call under this file; `/reparse` is the file's own, everything else its receipt's. */
  async function send(method: string, path: string, body?: unknown) {
    setBusy(true);
    setError(undefined);
    const res = await call(method, `/files/${fileId}${path === "/reparse" ? "" : "/receipt"}${path}`, body);
    setBusy(false);
    if (!res.ok) setError(receiptError(res.status, res.code));
    else router.refresh();
  }

  const reading = data.job === "queued" || data.job === "running";
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="font-medium">Receipt</h2>
      {!r && <p className="text-sm text-muted-foreground">A model can read the lines of this photo. You check them before anything changes.</p>}
      {data.job === "failed" && <p className="text-sm text-critical">The photo could not be read.</p>}
      {reading ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm">Waiting to be read.</p>
          <button type="button" onClick={() => router.refresh()} className={button}>Check again</button>
        </div>
      ) : r?.status !== "applied" ? (
        data.canRead === "yes" ? (
          <button type="button" disabled={busy} onClick={() => send("POST", "/read")} className={button}>{r ? "Read again" : "Read this receipt"}</button>
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{CANNOT_READ[data.canRead]}</p>
            {data.canRead === "not_parsed" && <button type="button" onClick={() => router.refresh()} className={button}>Check again</button>}
            {data.canRead === "parse_failed" && <button type="button" disabled={busy} onClick={() => send("POST", "/reparse")} className={button}>Parse again</button>}
          </div>
        )
      ) : null}
      {error && <p role="alert" className="rounded-lg bg-critical/15 p-3 text-sm">{error}</p>}
      {/* Keyed by what was read, so a new answer resets the form. */}
      {r && <Split key={JSON.stringify(r)} fileId={fileId} data={data} categories={categories} busy={busy} send={send} />}
    </section>
  );
}

function Split({ fileId, data, categories, busy, send }: { fileId: string; data: Data; categories: Category[]; busy: boolean; send: Send }) {
  const r = data.receipt!;
  const applied = r.status === "applied";
  const [total, setTotal] = useState(toText(Number(r.total)));
  const [date, setDate] = useState(r.date ?? "");
  const [lines, setLines] = useState(() => r.items.map((i, key) => ({ key, name: i.name, amount: toText(i.amount), categoryId: i.categoryId ?? "" })));
  const [candidates, setCandidates] = useState(data.candidates);
  const [chosen, setChosen] = useState(r.transactionId ?? (data.candidates.length === 1 ? data.candidates[0]!.id : ""));

  const totalRappen = toRappen(total);
  const amounts = lines.map((l) => toRappen(l.amount));
  const sum = amounts.reduce<number>((a, n) => a + (n ?? 0), 0);
  const adds = totalRappen !== null && totalRappen > 0 && amounts.every((n) => n !== null) && sum === totalRappen;
  const match = candidates.find((c) => c.id === chosen && totalRappen !== null && Number(c.amount) === -totalRappen);
  const set = (key: number, patch: Partial<(typeof lines)[number]>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  async function lookUp(day = date) {
    if (totalRappen === null || totalRappen <= 0) return;
    const res = await fetch(`/api/v1/files/${fileId}/receipt?total=${totalRappen}&date=${encodeURIComponent(day)}`).catch(() => null);
    if (res?.ok) setCandidates(((await res.json()) as Data).candidates);
  }

  const groups = categories.filter((c) => !c.parent && c.kind === "expense");
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {r.merchant || "Unknown shop"}
        {r.currency !== "CHF" && ` · ${r.currency}`}
        <span className="block text-xs text-muted-foreground">Read by {r.model}. Compare with the photo.</span>
      </p>
      <fieldset disabled={applied || busy} className="min-w-0 space-y-3">
        <legend className="sr-only">Lines of the receipt</legend>
        <ul className="space-y-3">
          {lines.map((l, i) => (
            <li key={l.key} className="grid grid-cols-[minmax(0,1fr)_6rem_2.75rem] gap-2 border-b border-border pb-3">
              <input aria-label={`Line ${i + 1}: name`} value={l.name} onChange={(e) => set(l.key, { name: e.target.value })} className={field} />
              <input aria-label={`Line ${i + 1}: amount`} inputMode="decimal" value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} className={`${field} text-right tabular-nums`} />
              <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className="min-h-11 min-w-11 text-brand-ink">×</button>
              <select aria-label={`Line ${i + 1}: category`} value={l.categoryId} onChange={(e) => set(l.key, { categoryId: e.target.value })} className={`${field} col-span-3`}>
                <option value="">Same category as the booking</option>
                {groups.map((g) => (
                  <optgroup key={g.id} label={g.name}>
                    {categories.filter((c) => c.parent === g.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </li>
          ))}
        </ul>
        {!applied && (
          <button type="button" onClick={() => setLines((all) => [...all, { key: Math.max(-1, ...all.map((l) => l.key)) + 1, name: "", amount: "", categoryId: "" }])} className={button}>Add a line</button>
        )}
        <label className="flex items-center justify-between gap-2 text-sm font-medium">
          Total paid
          <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} onBlur={() => lookUp()} className={`${field} w-32 text-right tabular-nums`} />
        </label>
        <label className="flex items-center justify-between gap-2 text-sm font-medium">
          Date
          <input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              void lookUp(e.target.value);
            }}
            className={`${field} w-44`}
          />
        </label>
        {!adds && <p role="status" className="text-sm text-critical">Lines add up to {money(sum)}{totalRappen !== null && `, the total is ${money(totalRappen)}`}.</p>}
        {!applied && (
          <div className="space-y-1">
            <p id="booking-label" className="text-sm font-medium">Booking</p>
            {candidates.length === 0 && <p className="text-sm text-muted-foreground">No booking of this amount around that date. Upload the statement it is on, or correct the total or the date (an empty date shows every booking of this amount).</p>}
            <div role="radiogroup" aria-labelledby="booking-label">
              {candidates.map((c) => (
                <label key={c.id} className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="radio" name="booking" checked={chosen === c.id} onChange={() => setChosen(c.id)} className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{day(c.booking_date)} · {c.counterparty || c.text}{c.private && " · private"}</span>
                  <span className="tabular-nums">{money(c.amount)}</span>
                </label>
              ))}
            </div>
            {match && match.private !== r.private && (
              <p className="text-sm text-muted-foreground">
                {match.private ? "The booking is private, so this receipt and its photo become private to you." : "The booking is shared, so everyone in the household will see this receipt and its photo."}
              </p>
            )}
          </div>
        )}
      </fieldset>
      {applied ? (
        <div className="space-y-2">
          <p role="status" className="text-sm">
            {r.transactionId ? (
              <>
                Split applied. <Link href={`/transactions/${r.transactionId}`} className="inline-flex min-h-11 items-center text-brand-ink">Show the booking</Link>
              </>
            ) : (
              "The booking this was applied to is gone, so the split does not count."
            )}
          </p>
          <button type="button" disabled={busy} onClick={() => send("DELETE", "/split")} className={button}>Remove split</button>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy || !adds || !match || r.currency !== "CHF"}
          onClick={() => send("PUT", "/split", { transactionId: match!.id, total: totalRappen, date, items: lines.map((l) => ({ name: l.name, amount: toRappen(l.amount), categoryId: l.categoryId || null })) })}
          className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          Apply split
        </button>
      )}
      {r.currency !== "CHF" && <p className="text-sm text-muted-foreground">Only receipts in CHF can be applied.</p>}
    </div>
  );
}
