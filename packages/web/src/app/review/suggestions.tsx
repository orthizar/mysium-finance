"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call, saveError } from "@/lib/call";

const button = "min-h-11 rounded-lg border border-border px-4 text-sm disabled:opacity-60";

/** Ask the model about the bookings in the inbox. Only shown when the operator measured and enabled it. */
export function AskSuggestions({ destination, pending }: { destination: string; pending: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [pending, router]);
  const ask = async () => {
    setBusy(true);
    setError(undefined);
    const r = await call("POST", "/suggestions/categories");
    setBusy(false);
    if (!r.ok) setError(r.code === "not_allowed" ? "Model processing is not switched on for these documents (Settings, Household)." : saveError(r));
    else router.refresh();
  };
  return (
    <div className="space-y-2">
      <button type="button" disabled={busy || pending > 0} onClick={ask} className={button}>
        Suggest categories
      </button>
      <p className="break-words text-xs text-muted-foreground">
        Sends the text and amount of these bookings to {destination}. A suggestion changes nothing until you use it.
      </p>
      {pending > 0 && <p role="status" className="text-sm">Asking the model…</p>}
      {error && <p role="alert" className="text-sm text-critical-ink">{error}</p>}
    </div>
  );
}

/** Take a suggested category for this one booking; no rule is made from a model's answer. */
export function UseSuggestion({ txnId, category, name }: { txnId: string; category: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const use = async () => {
    setBusy(true);
    setError(undefined);
    const r = await call("POST", `/transactions/${txnId}/category`, { category, similar: false });
    setBusy(false);
    if (!r.ok) setError(saveError(r));
    else router.refresh();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 text-muted-foreground">Model suggests {name}</span>
      <button type="button" disabled={busy} onClick={use} className={button}>
        Use
      </button>
      {error && <span role="alert" className="text-critical-ink">{error}</span>}
    </div>
  );
}
