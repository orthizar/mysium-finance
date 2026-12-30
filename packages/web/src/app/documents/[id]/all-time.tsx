"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { call } from "@/lib/call";

/** A crypto export prints no balances: only its uploader knows that nothing is missing from it. */
export function AllTime({ fileId, allTime }: { fileId: string; allTime: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function change(next: boolean) {
    setBusy(true);
    setMessage("");
    const r = await call("PATCH", `/files/${encodeURIComponent(fileId)}/all-time`, { allTime: next });
    setBusy(false);
    setMessage(r.ok ? "Reading it again. Reload in a moment to see the result." : "That did not work. Reload the page and try again.");
    if (r.ok) router.refresh();
  }

  return (
    <div className="space-y-1">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 font-medium">
        <input type="checkbox" className="size-5 shrink-0" checked={allTime} disabled={busy} onChange={(e) => change(e.target.checked)} />
        This is my all-time export
      </label>
      <p className="text-muted-foreground">
        Tick it only if the export starts at the day the account was opened. The coins you hold are then worked out from it. Completeness cannot be checked.
      </p>
      <p role="status">{message}</p>
    </div>
  );
}
