"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { call, saveError } from "@/lib/call";

/** Inline monthly budget in whole francs; empty removes it. */
export function BudgetEditor({ category, value }: { category: string; value: number | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="min-h-11 px-1 text-xs text-brand-ink">
        {value ? "Edit budget" : "Set budget"}
      </button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const v = Number(new FormData(e.currentTarget).get("limit"));
        start(async () => {
          setError(undefined);
          const r = await call("PUT", `/budgets/${category}`, { limit: v > 0 ? v * 100 : null });
          if (!r.ok) return setError(saveError(r));
          setOpen(false);
          router.refresh();
        });
      }}
    >
      <label className="sr-only" htmlFor={`b-${category}`}>Monthly budget in CHF</label>
      <input id={`b-${category}`} name="limit" type="number" inputMode="numeric" min={0} step={10} defaultValue={value ? value / 100 : ""} placeholder="CHF / month" className="min-h-11 w-28 rounded-lg border border-input bg-card px-2 text-base" autoFocus />
      <button disabled={pending} className="min-h-11 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground">Save</button>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
    </form>
  );
}
