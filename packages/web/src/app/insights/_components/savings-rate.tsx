"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";

const ARC = "M20,100 A80,80 0 0 1 180,100";
const LENGTH = Math.PI * 80;

/** A point of the half ring at `f` (0 to 1) of its way, `r` from the centre. */
const onArc = (f: number, r: number): [number, number] => [100 - r * Math.cos(Math.PI * f), 100 - r * Math.sin(Math.PI * f)];

/** One value against one target: the gauge always shows the number, and the goal in words. */
export function SavingsRate({ rate, goal, month }: { rate: number | null; goal: number | null; month: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const max = Math.min(100, Math.max(40, rate ?? 0, goal === null ? 0 : goal + 10));
  const filled = Math.max(0, Math.min(1, (rate ?? 0) / max));
  const mark = goal === null ? null : { a: onArc(goal / max, 68), b: onArc(goal / max, 92) };

  const save = (percent: number | null) =>
    start(async () => {
      setError(undefined);
      const r = await call("PUT", "/savings-goal", { percent });
      if (!r.ok) return setError(saveError(r));
      setEditing(false);
      router.refresh();
    });

  return (
    <Section title="Savings rate">
      <svg viewBox="0 0 200 112" width={240} className="mx-auto block max-w-full" role="img" aria-label={rate === null ? `No income in ${month}` : `${rate} % of the income of ${month} saved${goal === null ? "" : `, the goal is ${goal} %`}`}>
        <path d={ARC} fill="none" strokeWidth={14} strokeLinecap="round" className="stroke-track" />
        {filled > 0 && <path d={ARC} fill="none" strokeWidth={14} strokeLinecap="round" strokeDasharray={`${filled * LENGTH} ${LENGTH}`} className="stroke-chart-1" />}
        {mark && <line x1={mark.a[0]} y1={mark.a[1]} x2={mark.b[0]} y2={mark.b[1]} strokeWidth={3} strokeLinecap="round" className="stroke-foreground" />}
        <g textAnchor="middle">
          <text x={100} y={88} className="fill-foreground text-[28px] font-semibold">
            {rate === null ? "–" : `${rate} %`}
          </text>
          <text x={100} y={107} className="fill-muted-foreground text-xs">
            {rate === null ? "no income" : "of income saved"}
          </text>
        </g>
      </svg>
      <p className="mt-2 text-center text-sm">
        {goal === null ? (
          <span className="text-muted-foreground">No goal set.</span>
        ) : (
          <>
            Goal {goal} %
            {rate !== null && <span className={rate >= goal ? "text-good-ink" : "text-warning-ink"}> · {rate >= goal ? (rate === goal ? "met" : `ahead by ${rate - goal} points`) : `${goal - rate} points short`}</span>}
          </>
        )}
      </p>
      {editing ? (
        <form
          className="mt-3 flex flex-wrap items-end justify-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(Number(new FormData(e.currentTarget).get("percent")));
          }}
        >
          <div className="w-40">
            <Field label="Goal in percent">
              <Input name="percent" type="number" inputMode="numeric" min={1} max={100} step={1} required defaultValue={goal ?? ""} autoFocus />
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={pending}>
            Save
          </Button>
          {goal !== null && (
            <Button disabled={pending} onClick={() => save(null)}>
              Remove goal
            </Button>
          )}
          <Button variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className="mt-2 flex justify-center">
          <Button variant="ghost" onClick={() => setEditing(true)}>
            {goal === null ? "Set a goal" : "Change goal"}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-center text-sm text-critical-ink">
          {error}
        </p>
      )}
    </Section>
  );
}
