"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { SIGN_IN_AGAIN, errorMessage, type Household } from "@/lib/household";

/** The opt-ins to model inference (RFC 0006): the household's and my own. Shown when a provider is configured, or while either is on. */
export function Inference({ household }: { household: Household }) {
  const router = useRouter();
  const { enabled, mine, provider } = household.inference;
  const [confirm, setConfirm] = useState<"household" | "me">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);

  async function set(who: "household" | "me", value: boolean) {
    setBusy(true);
    setError(undefined);
    setSignedOut(false);
    const r = await call("PUT", who === "me" ? "/household/inference/me" : "/household/inference", { enabled: value });
    setBusy(false);
    setConfirm(undefined);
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
          ). When this is on, text and images of this household&apos;s documents can be sent there, including account numbers, names and receipts. Private documents and accounts are included only if their owner also turns that on below, and so is a document that is not cleanly booked yet (a scan, an unknown layout, one in review): for those, whoever uploaded it decides. Unless that address is your own machine, they leave your server.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">No model provider is set up on this server, so nothing is sent. What is switched on here stays on and would apply to a provider set up later.</p>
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
          onClick={() => (enabled ? set("household", false) : setConfirm("household"))}
          className="min-h-11 rounded-lg border border-border px-4 text-sm disabled:opacity-60"
        >
          {enabled ? "Turn off" : "Turn on"}
        </button>
      ) : (
        <p className="text-sm text-muted-foreground">Only admins can change this.</p>
      )}
      <div className="space-y-2 border-t border-border pt-3">
        <h3 className="text-sm font-medium">My private documents and unclear uploads</h3>
        <p role="status" className="text-sm">
          {mine ? (enabled ? "Included: your private accounts and documents, and your uploads that are not cleanly booked, can be sent too." : "You allow it, but it is off for this household.") : "Not included. Your private accounts and documents, and your uploads that are not cleanly booked, are not sent."}
        </p>
        <button type="button" disabled={busy} onClick={() => (mine ? set("me", false) : setConfirm("me"))} className="min-h-11 rounded-lg border border-border px-4 text-sm disabled:opacity-60">
          {mine ? "Exclude mine" : "Include mine"}
        </button>
      </div>
      <ConfirmDialog
        open={!!confirm}
        busy={busy}
        title={confirm === "me" ? "Include your documents?" : "Send documents to the model?"}
        confirmLabel={confirm === "me" ? "Include" : "Turn on"}
        onConfirm={() => confirm && set(confirm, true)}
        onCancel={() => setConfirm(undefined)}
      >
        <p>
          {confirm === "me" ? "Your private accounts and documents, and your uploads that are not cleanly booked," : "Cleanly booked shared documents of this household"} can then be sent to <span className="break-all">{provider?.destination}</span>
          {confirm === "me" ? " while the household has this turned on." : ". Private ones only if their owner also allows it, others only if their uploader does."}
        </p>
        <p>This stays on if the server is later set up with a different provider or address: you are not asked again.</p>
        <p>You can turn it off at any time. What was already sent cannot be taken back.</p>
      </ConfirmDialog>
    </section>
  );
}
