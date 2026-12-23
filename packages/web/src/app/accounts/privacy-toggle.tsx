"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { SIGN_IN_AGAIN, errorMessage, numberLabel, privacyAction, type Account } from "@/lib/household";

export function PrivacyToggle({ account }: { account: Account }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);
  const action = privacyAction(account);
  if (!action) return null;
  const toPrivate = action === "make-private";

  async function confirm() {
    setBusy(true);
    setError(undefined);
    setSignedOut(false);
    const r = await call("PATCH", `/accounts/${encodeURIComponent(account.id)}/privacy`, { private: toPrivate });
    setBusy(false);
    setOpen(false);
    if (!r.ok) {
      setSignedOut(r.status === 401);
      return setError(errorMessage("privacy", r.status, r.code));
    }
    router.refresh();
  }

  return (
    <div className="space-y-1">
      <button type="button" onClick={() => setOpen(true)} className="min-h-11 rounded-lg border border-border px-3 text-sm">
        {toPrivate ? "Make private" : "Make shared"}
        <span className="sr-only"> for the account {numberLabel(account.number)}</span>
      </button>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
          {signedOut && (
            <>
              {" "}
              <a href="/signin" className="underline">
                {SIGN_IN_AGAIN}
              </a>
            </>
          )}
        </p>
      )}
      <ConfirmDialog
        open={open}
        busy={busy}
        title={toPrivate ? "Make this account private?" : "Share this account with the household?"}
        confirmLabel={toPrivate ? "Make private" : "Make shared"}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      >
        {toPrivate ? (
          <>
            <p>
              This hides the account&apos;s statements, transactions and documents from everyone else in the household. Only you will see them.
            </p>
            <p>Documents that also belong to other accounts stay shared. You can make the account shared again at any time.</p>
          </>
        ) : (
          <>
            <p>This lets everyone in the household see the account&apos;s statements, transactions and documents.</p>
            <p>You can make the account private again later, but anyone who has seen the data will have already seen it.</p>
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}
