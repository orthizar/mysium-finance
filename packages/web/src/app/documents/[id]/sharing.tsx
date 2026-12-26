"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/call";

/** The uploader's switch on a personal document. The server decides whether there is one. */
export function Sharing({ fileId, action }: { fileId: string; action: "make-shared" | "make-private" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const share = action === "make-shared";

  async function confirm() {
    setBusy(true);
    setFailed(false);
    const r = await call("PATCH", `/files/${encodeURIComponent(fileId)}/privacy`, { private: !share });
    setBusy(false);
    setOpen(false);
    if (!r.ok) return setFailed(true);
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">{share ? "Only you can see this document." : "Everyone in your household can see this document."}</p>
      <Button onClick={() => setOpen(true)}>{share ? "Share with household" : "Make private"}</Button>
      {failed && (
        <p role="alert" className="text-critical-ink">
          That did not work. Reload the page and try again.
        </p>
      )}
      <ConfirmDialog
        open={open}
        busy={busy}
        title={share ? "Share this document with the household?" : "Make this document private?"}
        confirmLabel={share ? "Share" : "Make private"}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      >
        <p>
          {share
            ? "Everyone in the household will see the file and what was read from it. Anyone who has seen it will have seen it, even if you take it back."
            : "Only you will see the file and what was read from it."}
        </p>
      </ConfirmDialog>
    </div>
  );
}
