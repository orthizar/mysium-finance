"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/call";

/** Parse the file again with the current parser. What a person entered is kept. */
export function Reread({ fileId, scanBooked }: { fileId: string; scanBooked: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [asking, setAsking] = useState(false);

  async function reread() {
    setBusy(true);
    const r = await call("POST", `/files/${encodeURIComponent(fileId)}/reparse`);
    setBusy(false);
    setAsking(false);
    setMessage(r.ok ? "Queued to be read again." : r.status === 401 ? "You are signed out." : "That did not work. Try again.");
    router.refresh();
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={busy} onClick={() => (scanBooked ? setAsking(true) : reread())}>
        Read again
      </Button>
      <span role="status" className="text-sm text-muted-foreground">
        {message}
      </span>
      <ConfirmDialog open={asking} busy={busy} title="Read this scan again?" confirmLabel="Read again" danger onConfirm={reread} onCancel={() => setAsking(false)}>
        <p>This document was booked from a scan. If it reads differently now, its bookings are removed until you check and book it again.</p>
      </ConfirmDialog>
    </div>
  );
}
