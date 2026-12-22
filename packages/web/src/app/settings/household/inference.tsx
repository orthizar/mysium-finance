"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { SIGN_IN_AGAIN, errorMessage, type Household } from "@/lib/household";

/** The household's opt-in to model inference (RFC 0006). Shown when a provider is configured, or while still switched on. */
export function Inference({ household }: { household: Household }) {
  const router = useRouter();
  const { enabled, provider } = household.inference;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);

  async function set(value: boolean) {
    setBusy(true);
    setError(undefined);
    setSignedOut(false);
    const r = await call("PUT", "/household/inference", { enabled: value });
    setBusy(false);
    setConfirm(false);
    if (!r.ok) {
      setError(errorMessage("inference", r.status, r.code));
      setSignedOut(r.status === 401);
      return;
    }
    router.refresh();
  }

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="font-medium">Reading documents with a model</h2>
      {provider ? (
        <p className="text-sm text-muted-foreground">
          This server is set up to use {provider.name} at <span className="break-all font-medium">{provider.destination}</span> (model{" "}
          <span className="break-all">{provider.model}</span>
          {provider.visionModel && (
            <>
              , images: <span className="break-all">{provider.visionModel}</span>
            </>
          )}
          ). When this is on, text and images of this household&apos;s documents can be sent there, including account numbers, names, receipts and the documents of private accounts. Unless that address is your own machine, they leave your server.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">No model provider is set up on this server, so nothing is sent. This household is still opted in, and that would apply to a provider set up later.</p>
      )}
      <p role="status" className="text-sm">
        {enabled ? "On for this household." : "Off for this household. Nothing is sent."}
      </p>
      {error && (
        <p role="alert" className="rounded-lg bg-critical/15 p-3 text-sm">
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
      {household.role === "admin" ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => (enabled ? set(false) : setConfirm(true))}
          className="min-h-11 rounded-lg border border-border px-4 text-sm disabled:opacity-60"
        >
          {enabled ? "Turn off" : "Turn on"}
        </button>
      ) : (
        <p className="text-sm text-muted-foreground">Only admins can change this.</p>
      )}
      <ConfirmDialog open={confirm} busy={busy} title="Send documents to the model?" confirmLabel="Turn on" onConfirm={() => set(true)} onCancel={() => setConfirm(false)}>
        <p>
          Documents of everyone in this household, private accounts included, can then be sent to <span className="break-all">{provider?.destination}</span>.
        </p>
        <p>You can turn it off at any time. What was already sent cannot be taken back.</p>
      </ConfirmDialog>
    </section>
  );
}
