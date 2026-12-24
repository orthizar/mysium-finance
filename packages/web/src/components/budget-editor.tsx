"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { call, saveError } from "@/lib/call";

/** Inline monthly budget in whole francs; empty removes it. */
export function BudgetEditor({ category, value }: { category: string; value: number | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  if (!open)
    return (
      <Button variant="ghost" onClick={() => setOpen(true)}>
        {value ? "Edit budget" : "Set budget"}
      </Button>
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
      <div className="w-36">
        <Field label="Monthly budget in CHF" labelStyle="sr">
          <Input name="limit" type="number" inputMode="numeric" min={0} step={10} defaultValue={value ? value / 100 : ""} placeholder="CHF / month" autoFocus />
        </Field>
      </div>
      <Button type="submit" variant="primary" disabled={pending}>
        Save
      </Button>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
    </form>
  );
}
