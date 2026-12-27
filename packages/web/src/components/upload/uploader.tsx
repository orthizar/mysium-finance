"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/field";
import { cx } from "@/lib/cx";

interface Result {
  name: string;
  id?: string;
  duplicate?: boolean;
  skipped?: string;
}

/** The backend's skip codes in words; an unknown one is shown as it is. */
const SKIPPED: Record<string, string> = {
  "unsupported-type": "this file type is not supported",
  "too-large": "the file is too large",
  "zip-limit": "the ZIP archive holds too much to expand",
  empty: "the file is empty",
};

/** `onNavigate` closes the sheet around it when a link leads away; `onProblem` reports a failed or skipped file. */
export function Uploader({ mappings, onNavigate, onProblem }: { mappings: { name: string; currency?: string }[]; onNavigate?: () => void; onProblem?: () => void }) {
  const router = useRouter();
  const camera = useRef<HTMLInputElement>(null);
  const [mapping, setMapping] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string>();

  async function send(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError(undefined);
    const form = new FormData();
    for (const f of files) form.append("file", f);
    if (mapping) form.append("mapping", mapping);
    try {
      const r = await fetch("/api/files", { method: "POST", body: form });
      if (!r.ok) throw new Error(`Upload failed (HTTP ${r.status})`);
      const done = (await r.json()).results as Result[];
      setResults(done);
      if (done.some((x) => x.skipped)) onProblem?.();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      onProblem?.();
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
      if (camera.current) camera.current.value = "";
    }
  }

  const added = results.filter((r) => r.id).length;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">PostFinance PDFs, camt.053, CSV, a ZIP export, or a photo of a receipt. Files already uploaded are skipped.</p>
      {mappings.length > 0 && (
        <Field label="CSV mapping">
          <Select value={mapping} disabled={busy} onChange={(e) => setMapping(e.target.value)}>
            <option value="">Automatic (the one that reconciles)</option>
            {mappings.map((m) => (
              <option key={m.name} value={m.name}>
                {`${m.name} (${m.currency ?? "CHF"})`}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Link href="/settings/csv" onClick={onNavigate} className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
        {mappings.length ? "Manage CSV mappings" : "Set up a CSV mapping to upload CSV exports"}
      </Link>
      <div
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => (e.preventDefault(), setDrag(false), send(e.dataTransfer.files))}
        className={cx("flex flex-col items-center gap-3 rounded-xl border-2 border-dashed p-5 text-center", drag ? "border-brand bg-muted" : "border-input")}
      >
        <p className="font-medium">{busy ? "Uploading…" : "Drop files here"}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button disabled={busy} onClick={() => input.current?.click()}>
            Choose files
          </Button>
          <Button disabled={busy} onClick={() => camera.current?.click()}>
            Take a photo
          </Button>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          aria-label="Files to upload"
          accept="application/pdf,application/zip,.zip,.xml,application/xml,text/xml,.csv,text/csv,image/*"
          onChange={(e) => send(e.target.files)}
          className="hidden"
        />
        <input ref={camera} type="file" accept="image/*" capture="environment" aria-label="Photo to upload" onChange={(e) => send(e.target.files)} className="hidden" />
      </div>
      <p aria-live="polite" className="text-sm">
        {error && <span className="text-critical-ink">{error}</span>}
        {!error && results.length > 0 && (
          <>
            {added} new, {results.filter((r) => r.duplicate).length} already uploaded
            {results.some((r) => r.skipped) && `, ${results.filter((r) => r.skipped).length} skipped`}.{" "}
            <Link href="/documents" onClick={onNavigate} className="text-brand-ink underline">
              See documents
            </Link>
          </>
        )}
      </p>
      {results.some((r) => r.skipped) && (
        <ul aria-label="Skipped files" className="space-y-1 text-sm">
          {results
            .filter((r) => r.skipped)
            .map((r, i) => (
              <li key={i} className="break-words">
                <span className="font-medium">{r.name}</span>: {SKIPPED[r.skipped!] ?? r.skipped}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
