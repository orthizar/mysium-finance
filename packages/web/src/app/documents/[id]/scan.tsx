"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { day, money } from "@/lib/format";

export interface ScanInfo {
  hash: string;
  bookable: boolean;
  booked: boolean;
  newAccount: boolean;
  gapBefore?: string;
  gapAfter?: string;
}

const FAILED: Record<string, string> = {
  changed: "The reading has changed. Reload the page and check it again.",
  not_bookable: "This document can no longer be booked from the scan.",
  new_account: "Confirm that the account number is new.",
};

/** Reloads the page while the worker is reading the file. */
export function Reading() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [router]);
  return (
    <p role="status" className="rounded-lg bg-muted p-3 text-sm">
      Reading the document…
    </p>
  );
}

/** What was read from a scan, to compare with the image, and the buttons to book it or take it back. */
export function Scan({
  fileId,
  scan,
  account,
  period,
  opening,
  closing,
  currency,
}: {
  fileId: string;
  scan: ScanInfo;
  account: string;
  period: [string?, string?];
  opening: number;
  closing: number;
  /** Of the statement, when it is not in francs. */
  currency?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isNew, setNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const send = async (path: string, body?: unknown) => {
    setBusy(true);
    setError(undefined);
    const r = await call("POST", `/files/${encodeURIComponent(fileId)}/${path}`, body);
    setBusy(false);
    setOpen(false);
    if (!r.ok) setError(r.status === 401 ? "You are signed out." : (FAILED[r.code ?? ""] ?? "That did not work. Try again."));
    router.refresh();
  };

  return (
    <Section title={scan.booked ? "Booked from a scan" : "Read from a scan"} className="space-y-3 text-sm">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">Account</dt>
        <dd className="break-all tabular-nums">{account || "not read"}</dd>
        <dt className="text-muted-foreground">Period</dt>
        <dd>{period[0] && period[1] ? `${day(period[0])} – ${day(period[1])}` : "not read"}</dd>
        <dt className="text-muted-foreground">Opening balance</dt>
        <dd className="tabular-nums">{money(opening, false, currency)}</dd>
        <dt className="text-muted-foreground">Closing balance</dt>
        <dd className="tabular-nums">{money(closing, false, currency)}</dd>
      </dl>
      {scan.gapBefore && <p className="rounded-lg bg-warning/15 p-3">No statement between {day(scan.gapBefore)} and this one.</p>}
      {scan.gapAfter && <p className="rounded-lg bg-warning/15 p-3">No statement between this one and {day(scan.gapAfter)}.</p>}
      {scan.booked ? (
        <>
          <p className="text-muted-foreground">A PDF, camt.053 or CSV original for this period replaces these bookings.</p>
          <Button onClick={() => setOpen(true)}>Remove scan bookings</Button>
        </>
      ) : scan.bookable ? (
        <>
          <p className="text-muted-foreground">Check every line against the image. Totals cannot catch a misread date or text.</p>
          {scan.newAccount && (
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" checked={isNew} onChange={(e) => setNew(e.target.checked)} className="size-5 shrink-0" />
              <span>This is a new account and the number is correct</span>
            </label>
          )}
          <Button variant="primary" onClick={() => setOpen(true)} disabled={scan.newAccount && !isNew}>
            Book from scan
          </Button>
        </>
      ) : null}
      {error && (
        <p role="alert" className="text-critical">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={open}
        title={scan.booked ? "Remove scan bookings?" : "Book from scan?"}
        confirmLabel={scan.booked ? "Remove" : "Book"}
        danger={scan.booked}
        busy={busy}
        onCancel={() => setOpen(false)}
        onConfirm={() => (scan.booked ? send("unbook-scan") : send("confirm-scan", { hash: scan.hash, newAccount: isNew }))}
      >
        <p>{scan.booked ? "The bookings from this scan are removed. The file stays and can be booked again." : "The lines become bookings. You confirm that they match the image."}</p>
      </ConfirmDialog>
    </Section>
  );
}

/** A text PDF that would take a scan's place waits for the person. */
export function Replace({ fileId, scans }: { fileId: string; scans: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <Section title="Bookings from a scan cover this period" className="space-y-3 text-sm">
      <p className="text-muted-foreground">Check the scan and this document. Replacing removes the scan bookings and books this one instead.</p>
      <div className="flex flex-wrap items-center gap-3">
        {scans.map((id, i) => (
          <Link key={id} href={`/documents/${id}`} className="inline-flex min-h-11 items-center text-brand-ink underline">
            Open scan {scans.length > 1 ? i + 1 : ""}
          </Link>
        ))}
        <Button variant="primary" onClick={() => setOpen(true)}>
          Replace scan bookings
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-critical">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={open}
        title="Replace scan bookings?"
        confirmLabel="Replace"
        danger
        busy={busy}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setBusy(true);
          setError(undefined);
          const r = await call("POST", `/files/${encodeURIComponent(fileId)}/replace-scans`, { scans });
          setBusy(false);
          setOpen(false);
          if (!r.ok) setError(r.status === 401 ? "You are signed out." : "That did not work. Reload the page and check again.");
          router.refresh();
        }}
      >
        <p>The bookings read from the scan are removed and this document is booked.</p>
      </ConfirmDialog>
    </Section>
  );
}
