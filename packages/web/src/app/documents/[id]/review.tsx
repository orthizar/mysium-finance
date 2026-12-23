"use client";
import { useEffect, useRef, useState } from "react";
import { day, money } from "@/lib/format";

interface Box {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ReviewTxn {
  id: string;
  booking_date: string;
  amount: string;
  text: string;
  counterparty: string | null;
  category_hint: string | null;
  boxes: Box[];
}

/**
 * The original document with what was parsed drawn on top. Tapping a booking
 * highlights its source; tapping a highlight selects the booking. Pages are
 * rendered by pdf.js to canvases; boxes are an SVG in PDF points over each.
 */
export function Review({ fileId, pages, txns, mime, full }: { fileId: string; pages: { width: number; height: number }[]; txns: ReviewTxn[]; mime: string; /** Show every line in full: a scan is compared word by word. */ full?: boolean }) {
  const pdf = mime === "application/pdf";
  const [sel, setSel] = useState<string>();
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      const doc = await pdfjs.getDocument({ url: `/api/files/${fileId}/raw` }).promise;
      for (let n = 1; n <= doc.numPages && !cancelled; n++) {
        const page = await doc.getPage(n);
        const canvas = canvases.current[n - 1];
        if (!canvas) continue;
        const scale = Math.min(3, window.devicePixelRatio * 1.5);
        const vp = page.getViewport({ scale });
        canvas.width = vp.width;
        canvas.height = vp.height;
        await page.render({ canvas, viewport: vp }).promise;
      }
    })().catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [fileId, pdf]);

  const select = (id: string, from: "doc" | "list") => {
    setSel(id);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (from === "doc") rows.current.get(id)?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    else document.getElementById(`box-${id}`)?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  };

  const highlights = (i: number) => (
    <svg viewBox={`0 0 ${pages[i]!.width} ${pages[i]!.height}`} className="absolute inset-0 size-full">
      {txns.flatMap((t) =>
        t.boxes
          .filter((b) => b.page === i + 1)
          .map((b, k) => (
            <rect
              key={`${t.id}-${k}`}
              id={k === 0 ? `box-${t.id}` : undefined}
              x={b.x0 - 2}
              y={b.y0 - 2}
              width={b.x1 - b.x0 + 4}
              height={b.y1 - b.y0 + 4}
              rx={2}
              onClick={() => select(t.id, "doc")}
              className={`cursor-pointer ${sel === t.id ? "fill-brand/35 stroke-brand-ink" : Number(t.amount) > 0 ? "fill-good/10 stroke-good/60" : "fill-brand/10 stroke-brand/60"}`}
              strokeWidth={sel === t.id ? 1.5 : 0.6}
            />
          )),
      )}
    </svg>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="space-y-3">
        {mime.startsWith("image/") && (
          <div className="relative overflow-hidden rounded-lg border border-border">
            <img src={`/api/files/${fileId}/raw`} alt="Uploaded document" className="w-full" />
            {pages[0] && highlights(0)}
          </div>
        )}
        {!pdf && !mime.startsWith("image/") && (
          <p className="text-sm text-muted-foreground">
            No preview for this file type.{" "}
            <a href={`/api/files/${fileId}/raw`} download className="inline-flex min-h-11 items-center text-brand-ink underline">
              Download the original
            </a>
          </p>
        )}
        {failed && <p className="text-sm text-critical-ink">The PDF could not be displayed.</p>}
        {pdf && pages.map((pg, i) => (
          <div key={i} className="relative overflow-hidden rounded-lg border border-border bg-white" style={{ aspectRatio: `${pg.width} / ${pg.height}` }}>
            <canvas ref={(el) => void (canvases.current[i] = el)} className="absolute inset-0 size-full" aria-label={`Page ${i + 1}`} />
            {highlights(i)}
          </div>
        ))}
      </div>
      <ul className="divide-y divide-border self-start rounded-xl border border-border bg-card lg:sticky lg:top-18 lg:max-h-[calc(100dvh-6rem)] lg:overflow-auto">
        {txns.map((t) => (
          <li key={t.id} ref={(el) => void (el ? rows.current.set(t.id, el) : rows.current.delete(t.id))}>
            <button
              type="button"
              onClick={() => select(t.id, "list")}
              aria-pressed={sel === t.id}
              className="flex w-full items-center gap-3 px-4 py-3 text-left aria-pressed:bg-muted"
            >
              <span className="min-w-0 flex-1">
                <span className={`block font-medium ${full ? "break-words" : "truncate"}`}>{t.counterparty || t.text}</span>
                <span className={`block text-xs text-muted-foreground ${full ? "break-words" : "truncate"}`}>
                  {day(t.booking_date)} · {t.text}
                  {t.category_hint ? ` · ${t.category_hint}` : ""}
                </span>
              </span>
              <span className={`shrink-0 tabular-nums ${Number(t.amount) > 0 ? "text-good-ink" : ""}`}>{money(t.amount)}</span>
            </button>
          </li>
        ))}
        {!txns.length && <li className="p-4 text-sm text-muted-foreground">No bookings parsed from this document.</li>}
      </ul>
    </div>
  );
}
