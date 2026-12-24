"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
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

  return (
    <form onSubmit={save} className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <Field label={`Depot for ${context}`} labelStyle="sr">
            <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">No depot</option>
              {depots.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
              <option value={OTHER}>Another number…</option>
            </Select>
          </Field>
        </div>
        {choice === OTHER && (
          <div className="min-w-0 flex-1 basis-40">
            <Field label={`Depot number for ${context}`} labelStyle="sr">
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="decimal" required placeholder="Depot number" />
            </Field>
          </div>
        )}
        <Button type="submit" disabled={busy || value === (assigned ?? "")}>
          {busy ? "Saving…" : "Save"}
          <span className="sr-only"> depot for {context}</span>
        </Button>
      </div>
      {shared && <p className="text-xs text-muted-foreground">This fee is shared: everyone in your household sees the depot number you choose.</p>}
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
    </form>
  );
}
