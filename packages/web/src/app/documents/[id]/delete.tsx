"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { SIGN_IN_AGAIN } from "@/lib/household";

export function DeleteDocument({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error: string; signedOut: boolean }>();

  async function confirm() {
    setBusy(true);
    setStatus(undefined);
    const r = await call("DELETE", `/files/${encodeURIComponent(id)}`);
    // Already gone (deleted elsewhere) is what was asked for.
    if (r.ok || r.status === 404) {
      router.push("/documents");
      router.refresh();
      return;
    }
    setBusy(false);
    setOpen(false);
    const error =
      r.status === 401
        ? "You are signed out."
        : r.code === "others_private"
          ? "This document holds bookings that are private to another member, so you cannot delete it."
          : "The document could not be deleted. Try again.";
    setStatus({ error, signedOut: r.status === 401 });
  }

  return (
    <div className="space-y-2">
      <button type="button" onClick={() => setOpen(true)} className="min-h-11 rounded-lg border border-border px-4 text-sm text-critical">
        Delete document
      </button>
      {status && (
        <p role="alert" className="text-sm text-critical">
          {status.error}
          {status.signedOut && (
            <>
              {" "}
              <a href="/signin" className="underline">
                {SIGN_IN_AGAIN}
              </a>
            </>
          )}
        </p>
      )}
      <ConfirmDialog open={open} busy={busy} danger title="Delete this document?" confirmLabel="Delete" onConfirm={confirm} onCancel={() => setOpen(false)}>
        <p className="break-all">{name}</p>
        <p>This removes the uploaded original and everything read from it, including its bookings. It cannot be undone.</p>
        <p>Bookings that another document also shows come back only when that document is read again.</p>
      </ConfirmDialog>
    </div>
  );
}
