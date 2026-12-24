"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/call";

/** Parse the file again with the current parser. What a person entered is kept. */
export function Reread({ fileId }: { fileId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await call("POST", `/files/${encodeURIComponent(fileId)}/reparse`);
          setBusy(false);
          setMessage(r.ok ? "Queued to be read again." : r.status === 401 ? "You are signed out." : "That did not work. Try again.");
          router.refresh();
        }}
      >
        Read again
      </Button>
      <span role="status" className="text-sm text-muted-foreground">
        {message}
      </span>
    </div>
  );
}
