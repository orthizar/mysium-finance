"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { cx } from "@/lib/cx";

export interface Box {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One thing that was read: a booking, a scan's line or a field of a certificate. Figures arrive formatted. */
export interface Item {
  id: string;
  title: string;
  sub?: string;
  value: string;
  moneyIn?: boolean;
  boxes: Box[];
}

/**
 * The document page: the original with a box over each thing that was read, the data beside it.
 * Choosing a box selects its row and the other way round. Pages are rendered by pdf.js to canvases;
 * boxes are an SVG in PDF points over each. On a phone a switch shows one side at a time.
 * `before` and `after` are the panels around the list.
 */
export function DocumentView({
  fileId,
  pages,
  mime,
  items,
  listTitle,
  full,
  before,
  after,
}: {
  fileId: string;
  pages: { width: number; height: number }[];
  mime: string;
  items: Item[];
  /** No list at all without a title (a receipt has its own lines). */
  listTitle?: string;
  /** Show every line in full: a scan is compared word by word. */
  full?: boolean;
  before?: React.ReactNode;
  after?: React.ReactNode;
}) {
  const pdf = mime === "application/pdf";
  const [sel, setSel] = useState<string>();
  const [pane, setPane] = useState<"data" | "doc">("data");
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

  // On a phone the box was hidden when its row was chosen: bring it into view with the document.
  useEffect(() => {
    if (pane === "doc" && sel) document.getElementById(`box-${sel}`)?.scrollIntoView({ block: "center" });
    // Only on switching: choosing a box must not move the page under the finger.
  }, [pane]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (id: string, from: "doc" | "list") => {
    setSel(id);
    const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    if (from === "doc") rows.current.get(id)?.scrollIntoView({ block: "nearest", behavior });
    else document.getElementById(`box-${id}`)?.scrollIntoView({ block: "nearest", behavior });
  };

  const highlights = (i: number) => (
    <svg viewBox={`0 0 ${pages[i]!.width} ${pages[i]!.height}`} className="absolute inset-0 size-full">
      {items.flatMap((t) =>
        t.boxes.map((b, k) =>
          b.page !== i + 1 ? null : (
            <rect
              key={`${t.id}-${k}`}
              id={k === 0 ? `box-${t.id}` : undefined}
              x={b.x0 - 2}
              y={b.y0 - 2}
              width={b.x1 - b.x0 + 4}
              height={b.y1 - b.y0 + 4}
              rx={2}
              // One stop in the tab order for each thing read, however many places it was read from.
              {...(k === 0 ? { tabIndex: 0, role: "button", "aria-label": `${t.title}, ${t.value}`, "aria-pressed": sel === t.id } : { "aria-hidden": true })}
              onClick={() => select(t.id, "doc")}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), select(t.id, "doc"))}
              className={cx(
                "cursor-pointer focus-visible:outline-2",
                sel === t.id ? "fill-brand/35 stroke-brand-ink" : t.moneyIn ? "fill-good/10 stroke-good/60" : "fill-brand/10 stroke-brand/60",
              )}
              strokeWidth={sel === t.id ? 1.5 : 0.6}
            />
          ),
        ),
      )}
    </svg>
  );

  const chosen = items.find((t) => t.id === sel);
  return (
    <>
      <div role="group" aria-label="Show" className="grid grid-cols-2 gap-1 lg:hidden">
        {(["data", "doc"] as const).map((p) => (
          <Button key={p} aria-pressed={pane === p} onClick={() => setPane(p)} className="aria-pressed:border-signal/50 aria-pressed:bg-signal/20">
            {p === "data" ? "Data" : "Document"}
          </Button>
        ))}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* It scrolls by itself on a wide screen, so the keyboard must be able to reach it. */}
        <div role="group" aria-label="Original" tabIndex={0} className={cx("min-w-0 space-y-3 rounded-lg lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-auto", pane !== "doc" && "max-lg:hidden")}>
          {chosen && (
            <p role="status" className="text-sm break-words lg:hidden">
              Selected: {chosen.title} {chosen.value}
            </p>
          )}
          {mime.startsWith("image/") && (
            <div className="relative overflow-hidden rounded-lg border border-border">
              <img src={`/api/files/${fileId}/raw`} alt="Uploaded document" width={pages[0]?.width} height={pages[0]?.height} className="h-auto w-full" />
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
          {pdf &&
            pages.map((pg, i) => (
              <div key={i} className="relative overflow-hidden rounded-lg border border-border bg-white" style={{ aspectRatio: `${pg.width} / ${pg.height}` }}>
                <canvas ref={(el) => void (canvases.current[i] = el)} className="absolute inset-0 size-full" aria-label={`Page ${i + 1}`} />
                {highlights(i)}
              </div>
            ))}
        </div>
        <div className={cx("min-w-0 space-y-4", pane !== "data" && "max-lg:hidden")}>
          {before}
          {listTitle && (
            <Section title={items.length ? `${listTitle} · ${items.length}` : listTitle} inset="list">
              <ul className="divide-y divide-border pb-2">
                {items.map((t) => (
                  <li key={t.id} ref={(el) => void (el ? rows.current.set(t.id, el) : rows.current.delete(t.id))}>
                    <button type="button" onClick={() => select(t.id, "list")} aria-pressed={sel === t.id} className="-mx-2 flex min-h-14 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-muted aria-pressed:bg-signal/15">
                      <span className="min-w-0 flex-1">
                        <span className={cx("block font-medium", full ? "break-words" : "truncate")}>{t.title}</span>
                        {t.sub && <span className={cx("block text-xs text-muted-foreground", full ? "break-words" : "truncate")}>{t.sub}</span>}
                      </span>
                      <span className={cx("shrink-0 tabular-nums", t.moneyIn && "text-good-ink")}>{t.value}</span>
                    </button>
                  </li>
                ))}
                {!items.length && <li className="py-3 text-sm text-muted-foreground">Nothing was read from this document.</li>}
              </ul>
            </Section>
          )}
          {after}
        </div>
      </div>
    </>
  );
}
