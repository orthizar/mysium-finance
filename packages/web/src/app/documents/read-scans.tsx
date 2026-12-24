"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/call";

/** Reads photos and documents waiting in review again. Books nothing by itself. */
export function ReadScans() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await call("POST", "/files/read-scans");
          setBusy(false);
          setMessage(r.ok ? "Reading scans in the background. Nothing is booked without you." : "That did not work. Try again.");
          router.refresh();
        }}
      >
        Read scans again
      </Button>
      <span role="status" className="text-muted-foreground">
        {message}
      </span>
    </div>
  );
}
