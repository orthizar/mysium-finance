"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { call } from "@/lib/call";

const OTHER = "other";

/** Choose the depot of a fee whose document prints none. `context` names the fee for screen readers. */
export function AssignDepot({ id, assigned, depots, shared, context }: { id: string; assigned: string | null; depots: string[]; shared: boolean; context: string }) {
  const router = useRouter();
  const [choice, setChoice] = useState(assigned ?? "");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const value = choice === OTHER ? typed.trim() : choice;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const r = await call("PUT", `/fees/${encodeURIComponent(id)}/account`, { account: value || null });
    setBusy(false);
    if (r.ok) return router.refresh();
    setError(
      r.status === 401
        ? "You are signed out. Reload the page and sign in again."
        : r.code === "invalid_depot"
          ? "A depot number has digits, optionally joined by dots or hyphens."
          : "The depot could not be saved. Reload the page and try again.",
    );
  }

  const field = "min-h-11 min-w-0 flex-1 basis-40 rounded-lg border border-border bg-background px-3 text-base";
  return (
    <form onSubmit={save} className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={`Depot for ${context}`} className={field}>
          <option value="">No depot</option>
          {depots.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
          <option value={OTHER}>Another number…</option>
        </select>
        {choice === OTHER && (
          <input value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="decimal" required aria-label={`Depot number for ${context}`} placeholder="Depot number" className={field} />
        )}
        <button type="submit" disabled={busy || value === (assigned ?? "")} className="min-h-11 rounded-lg border border-border px-4 text-sm disabled:opacity-50">
          {busy ? "Saving…" : "Save"}
          <span className="sr-only"> depot for {context}</span>
        </button>
      </div>
      {shared && <p className="text-xs text-muted-foreground">This fee is shared: everyone in your household sees the depot number you choose.</p>}
      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}
    </form>
  );
}
