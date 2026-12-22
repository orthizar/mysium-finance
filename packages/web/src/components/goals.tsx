"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { call, saveError } from "@/lib/call";
import { money } from "@/lib/format";

export interface Goal { id: string; name: string; target: string; saved: string; due: string | null }

/** Savings goals; the projection assumes the trailing 6-month saving rate continues. */
export function Goals({ goals, monthlySaving }: { goals: Goal[]; monthlySaving: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const send = (method: string, path: string, body?: object, done?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await call(method, path, body);
      if (!r.ok) return setError(saveError(r));
      done?.();
      router.refresh();
    });
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div>
        <h2 className="font-medium">Savings goals</h2>
        <p className="text-xs text-muted-foreground">
          You saved {money(monthlySaving, true)} a month on average over the last 6 months.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      <ul className="space-y-4">
        {goals.map((g) => {
          const left = Number(g.target) - Number(g.saved);
          const months = monthlySaving > 0 ? Math.ceil(left / monthlySaving) : null;
          const pct = Math.min(100, (Number(g.saved) / Number(g.target)) * 100);
          return (
            <li key={g.id} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{g.name}</span>
                <span className="text-sm tabular-nums">{money(g.saved, true)} / {money(g.target, true)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-track" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${g.name} progress`}>
                <div className="h-full rounded-full bg-brand-2" style={{ width: `${pct}%` }} />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                <span>{left <= 0 ? "Reached" : months ? `About ${months} month${months === 1 ? "" : "s"} at your current rate` : "Not reachable at your current rate"}</span>
                <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); const v = Number(new FormData(e.currentTarget).get("saved")); send("PATCH", `/goals/${g.id}`, { saved: v * 100 }); }}>
                  <label className="sr-only" htmlFor={`g-${g.id}`}>Saved so far in CHF</label>
                  <input id={`g-${g.id}`} name="saved" type="number" inputMode="numeric" min={0} defaultValue={Number(g.saved) / 100} className="min-h-11 w-24 rounded-md border border-input bg-card px-2 text-base" />
                  <button disabled={pending} className="min-h-11 px-2 text-brand-ink">Update</button>
                </form>
                <button disabled={pending} onClick={() => send("DELETE", `/goals/${g.id}`)} className="min-h-11 px-2 text-brand-ink">Remove</button>
              </div>
            </li>
          );
        })}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          // What was typed stays if it could not be saved.
          send("POST", "/goals", { name: String(f.get("name")), target: Number(f.get("target")) * 100 }, () => form.reset());
        }}
      >
        <label className="flex flex-col text-xs">Goal<input name="name" required maxLength={80} className="min-h-11 rounded-lg border border-input bg-card px-2 text-base" /></label>
        <label className="flex flex-col text-xs">Target CHF<input name="target" type="number" inputMode="numeric" min={1} required className="min-h-11 w-28 rounded-lg border border-input bg-card px-2 text-base" /></label>
        <button disabled={pending} className="min-h-11 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground">Add</button>
      </form>
    </section>
  );
}
