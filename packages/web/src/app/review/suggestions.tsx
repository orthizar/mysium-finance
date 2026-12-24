"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call, saveError } from "@/lib/call";
import { Button } from "@/components/ui/button";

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
      <Button disabled={busy || pending > 0} onClick={ask}>
        Suggest categories
      </Button>
      <p className="break-words text-xs text-muted-foreground">
        Sends the text and amount of these bookings to {destination}. A suggestion changes nothing until you use it.
      </p>
      {pending > 0 && <p role="status" className="text-sm">Asking the model…</p>}
      {error && <p role="alert" className="text-sm text-critical-ink">{error}</p>}
    </div>
  );
}
