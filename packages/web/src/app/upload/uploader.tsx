"use client";
import Link from "next/link";
import { useRef, useState } from "react";

interface Result {
  name: string;
  id?: string;
  duplicate?: boolean;
  skipped?: string;
}

export function Uploader() {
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
    try {
      const r = await fetch("/api/files", { method: "POST", body: form });
      if (!r.ok) throw new Error(`Upload failed (HTTP ${r.status})`);
      setResults((await r.json()).results);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  const added = results.filter((r) => r.id).length;
  return (
    <div className="space-y-4">
      <label
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => (e.preventDefault(), setDrag(false), send(e.dataTransfer.files))}
        className={`flex min-h-48 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center ${drag ? "border-brand bg-muted" : "border-border bg-card"}`}
      >
        <span className="font-medium">{busy ? "Uploading…" : "Choose files or take a photo"}</span>
        <span className="text-sm text-muted-foreground">PDF, camt.053 XML, CSV, ZIP, JPEG, PNG or HEIC</span>
        <input
          ref={input}
          type="file"
          multiple
          accept="application/pdf,application/zip,.zip,.xml,application/xml,text/xml,.csv,text/csv,image/*"
          disabled={busy}
          onChange={(e) => send(e.target.files)}
          className="sr-only"
        />
      </label>
      <p aria-live="polite" className="text-sm">
        {error && <span className="text-critical-ink">{error}</span>}
        {!error && results.length > 0 && (
          <>
            {added} new, {results.filter((r) => r.duplicate).length} already uploaded
            {results.some((r) => r.skipped) && `, ${results.filter((r) => r.skipped).length} skipped`}.{" "}
            <Link href="/documents" className="text-brand-ink underline">See documents</Link>
          </>
        )}
      </p>
    </div>
  );
}
