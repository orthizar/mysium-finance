import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { EchSource } from "./parsers/ch/ech0196/source";

/** A word on a page, in PDF points with the origin at the top left. */
export interface Word {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PdfText {
  pages: { width: number; height: number }[];
  words: Word[];
  /** The XML of an e-tax statement (eCH-0196) that the PDF carries, attached or as barcode sheets. */
  ech?: EchSource;
  /** Files attached to the PDF, as extractWords() found them. */
  attachments?: Uint8Array[];
}

/** Attachments of a PDF that are looked at. */
const MAX_ATTACHMENTS = 20;

/**
 * Words with coordinates. The text stream of PostFinance PDFs is unusable
 * (one glyph per line, reversed order), so every parser works from positions.
 */
export async function extractWords(data: Uint8Array): Promise<PdfText> {
  // pdfjs-dist 6 dropped `isEvalSupported` (it no longer evaluates code) and moved destroy() to the loading task.
  const task = getDocument({ data, useSystemFonts: false });
  const doc = await task.promise;
  const pages: PdfText["pages"] = [];
  const words: Word[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    pages.push({ width: vp.width, height: vp.height });
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [, b, , d, e, f] = item.transform as number[];
      if (Math.abs(b) > 0.01) continue; // rotated margin text
      const h = Math.abs(d) || item.height;
      words.push({ page: n, text: item.str.trim(), x0: e, x1: e + item.width, y0: vp.height - f - h, y1: vp.height - f });
    }
  }
  const attachments: Uint8Array[] = [];
  for (const [id, meta] of [...((await doc.getAttachments()) ?? [])].slice(0, MAX_ATTACHMENTS)) {
    const content = meta.content ?? (await doc.getAttachmentContent(id));
    if (content) attachments.push(content);
  }
  await task.destroy();
  return { pages, words, ...(attachments.length && { attachments }) };
}

/** Group words into visual lines (same page, baselines within `tol`). */
export function lines(words: Word[], tol = 2): Word[][] {
  const sorted = [...words].sort((p, q) => p.page - q.page || p.y1 - q.y1 || p.x0 - q.x0);
  const out: Word[][] = [];
  for (const w of sorted) {
    const last = out.at(-1);
    if (last && last[0].page === w.page && Math.abs(last[0].y1 - w.y1) <= tol) last.push(w);
    else out.push([w]);
  }
  for (const l of out) l.sort((p, q) => p.x0 - q.x0);
  return out.map(dropOverprint);
}

/**
 * Some PostFinance PDFs fake bold by drawing each glyph two or three times at
 * nearly the same position ("ZZaahhlluunngg"). Keep one of each.
 */
export function dropOverprint(line: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of line) {
    const dup = out.some((o) => o.text === w.text && Math.abs(o.x0 - w.x0) < 0.8 && Math.abs(o.y1 - w.y1) < 0.8);
    if (!dup) out.push(w);
  }
  return out;
}

/** Merge glyph-level items on one line into words (gap below `gap` points). */
export function mergeWords(line: Word[], gap = 1.5): Word[] {
  const out: Word[] = [];
  for (const w of line) {
    const last = out.at(-1);
    if (last && w.x0 - last.x1 < gap) {
      last.text += w.text;
      last.x1 = Math.max(last.x1, w.x1);
      last.y0 = Math.min(last.y0, w.y0);
      last.y1 = Math.max(last.y1, w.y1);
    } else out.push({ ...w });
  }
  return out;
}

/** Lines of merged words, the unit every parser consumes. */
export function wordLines(words: Word[]): Word[][] {
  return lines(words).map((l) => mergeWords(l));
}
