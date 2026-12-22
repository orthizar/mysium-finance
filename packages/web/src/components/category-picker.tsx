"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export interface Option {
  id: string;
  name: string;
  parent?: string;
}

/** Choose a category; optionally remember it for every booking at this merchant. */
export function CategoryPicker({ txnId, value, options, groups, merchant }: { txnId: string; value: string | null; options: Option[]; groups: Option[]; merchant?: string | null }) {
  const router = useRouter();
  const [similar, setSimilar] = useState(true);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const save = (category: string) =>
    start(async () => {
      const r = await fetch(`/api/v1/transactions/${txnId}/category`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category, similar }),
      });
      if (!r.ok) setError("Could not save");
      else router.refresh();
    });
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <label className="sr-only" htmlFor={`cat-${txnId}`}>Category</label>
      <select
        id={`cat-${txnId}`}
        defaultValue={value ?? ""}
        disabled={pending}
        onChange={(e) => save(e.target.value)}
        className="min-h-11 rounded-lg border border-input bg-card px-2 text-base"
      >
        <option value="" disabled>Choose a category</option>
        {groups.map((g) => (
          <optgroup key={g.id} label={g.name}>
            {options.filter((o) => o.parent === g.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </optgroup>
        ))}
      </select>
      {merchant && (
        <label className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} className="size-4" />
          Always for {merchant}
        </label>
      )}
      {error && <span role="alert" className="text-sm text-critical-ink">{error}</span>}
    </div>
  );
}
