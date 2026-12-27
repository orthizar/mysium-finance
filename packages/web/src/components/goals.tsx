"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { LeftOut } from "@/components/left-out";
import type { Unconverted } from "@/lib/unconverted";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";
import { money } from "@/lib/format";

export interface Goal { id: string; name: string; target: string; saved: string; due: string | null }

/** Savings goals; the projection assumes the trailing 6-month saving rate continues. */
export function Goals({ goals, monthlySaving, leftOut = [] }: { goals: Goal[]; monthlySaving: number | null; /** Not in the saving rate. */ leftOut?: Unconverted[] }) {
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
    <Section title="Savings goals">
      <p className="text-sm text-muted-foreground">
        {monthlySaving === null ? "No earlier months yet to work out a saving rate." : `You saved ${money(monthlySaving, true)} a month on average over the last 6 months.`}
      </p>
      <LeftOut lines={[{ label: "Not in that rate", items: leftOut }]} />
      {error && (
        <p role="alert" className="mt-2 text-sm text-critical-ink">
          {error}
        </p>
      )}
      <ul className="mt-3 divide-y divide-border">
        {goals.map((g) => {
          const left = Number(g.target) - Number(g.saved);
          const months = monthlySaving !== null && monthlySaving > 0 ? Math.ceil(left / monthlySaving) : null;
          const pct = Math.min(100, (Number(g.saved) / Number(g.target)) * 100);
          return (
            <li key={g.id} className="space-y-1 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="min-w-0 font-medium break-words">{g.name}</span>
                <span className="text-sm tabular-nums">
                  {money(g.saved, true)} / {money(g.target, true)}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-track" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${g.name} progress`}>
                <div className="h-full rounded-full bg-chart-1" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-sm text-muted-foreground">{left <= 0 ? "Reached" : months ? `About ${months} month${months === 1 ? "" : "s"} at your current rate` : monthlySaving === null ? `${money(left, true)} to go` : "Not reachable at your current rate"}</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const v = Number(new FormData(e.currentTarget).get("saved"));
                    send("PATCH", `/goals/${g.id}`, { saved: v * 100 });
                  }}
                >
                  <div className="w-32">
                    <Field label={`Saved so far for ${g.name}, in CHF`} labelStyle="sr">
                      <Input name="saved" type="number" inputMode="numeric" min={0} defaultValue={Number(g.saved) / 100} />
                    </Field>
                  </div>
                  <Button type="submit" disabled={pending}>
                    Update
                  </Button>
                </form>
                <Button variant="ghost" disabled={pending} onClick={() => send("DELETE", `/goals/${g.id}`)}>
                  Remove<span className="sr-only"> {g.name}</span>
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <form
        className="mt-2 flex flex-wrap items-end gap-2 border-t border-border pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          // What was typed stays if it could not be saved.
          send("POST", "/goals", { name: String(f.get("name")), target: Number(f.get("target")) * 100 }, () => form.reset());
        }}
      >
        <div className="min-w-0 flex-1 basis-40">
          <Field label="New goal">
            <Input name="name" required maxLength={80} />
          </Field>
        </div>
        <div className="w-32">
          <Field label="Target CHF">
            <Input name="target" type="number" inputMode="numeric" min={1} required />
          </Field>
        </div>
        <Button type="submit" variant="primary" disabled={pending}>
          Add
        </Button>
      </form>
    </Section>
  );
}
