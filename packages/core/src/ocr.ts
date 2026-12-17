import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractWords, type PdfText, type Word } from "./pdf";

/**
 * OCR for photos and image-only PDFs. It is optional and local: the engine is a CLI
 * (Tesseract) that is run as a subprocess, and nothing leaves the machine. It produces the
 * same positioned-word structure as `extractWords`, so the parsers are unchanged, and a
 * misread number simply fails the document's own totals and goes to review.
 */

/** PDF points per inch; rasterisation and photo size are expressed through it. */
const PT = 72;
/** Raster resolution for scans. 300 dpi is what Tesseract is tuned for. */
export const OCR_DPI = 300;
/** Words below this Tesseract confidence (0-100) are dropped, which makes totals fail, not guess. */
export const MIN_CONFIDENCE = 30;
/** A PDF with fewer text characters than this on all pages has no usable text layer. */
const TEXT_LAYER_MIN_CHARS = 20;

/** What an engine returns for one image: pixel-space words. */
export interface OcrPage {
  width: number;
  height: number;
  /** Resolution of the raster when it is not OCR_DPI (a capped page). */
  dpi?: number;
  words: { text: string; x0: number; y0: number; x1: number; y1: number; conf: number }[];
}

export interface OcrEngine {
  /** False when the binary or the language data is missing; callers then skip OCR. */
  available(): Promise<boolean>;
  /** Recognise one raster image (PNG, JPEG, ...). */
  recognise(image: Uint8Array, ext: string): Promise<OcrPage>;
  /**
   * Rasterise one page (1-based) of a PDF, at OCR_DPI or lower so the longest side stays within
   * MAX_RASTER_PX. `dpi` is the resolution actually used. Pages are done one at a time so that
   * only one PNG is in memory.
   */
  rasterisePage(pdf: Uint8Array, page: number): Promise<{ bytes: Uint8Array; ext: string; dpi: number }>;
}

/** Longest raster side in pixels: A4 at 300 dpi is 3508. A huge MediaBox is scaled down to this. */
export const MAX_RASTER_PX = 4000;
/** Per-subprocess wall-clock limit; a hung tesseract or pdftoppm is killed. */
export const OCR_TIMEOUT_MS = 120_000;
/** Pages OCR'd per document before it goes to review instead. */
export function maxOcrPages(): number {
  const n = Number(process.env.FINANCE_OCR_MAX_PAGES);
  return Number.isInteger(n) && n > 0 ? n : 20;
}

/** Image mimes that may reach the OCR engine, with the file extension used for each. */
const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/webp": "webp",
  "image/tiff": "tiff",
};

/** Run a subprocess; it is killed (SIGKILL) and the call rejects when it exceeds `timeoutMs`. */
export async function run(cmd: string[], timeoutMs = OCR_TIMEOUT_MS): Promise<{ code: number; out: string; err: string }> {
  // OMP_THREAD_LIMIT=1: Tesseract uses one thread per process, so a scan cannot saturate the host.
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, OMP_THREAD_LIMIT: "1" } });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    p.kill("SIGKILL");
  }, timeoutMs);
  try {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (timedOut) throw new Error(`${cmd[0]} timed out after ${timeoutMs} ms`);
    return { code, out, err };
  } finally {
    clearTimeout(timer);
  }
}

async function have(bin: string): Promise<boolean> {
  return Bun.which(bin) !== null;
}

async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "finance-ocr-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Parse Tesseract's TSV output (level 5 rows are words; level 1 carries the page size). */
export function parseTsv(tsv: string): OcrPage {
  const page: OcrPage = { width: 0, height: 0, words: [] };
  for (const row of tsv.split("\n").slice(1)) {
    const c = row.split("\t");
    if (c.length < 12) continue;
    const [level, , , , , , left, top, width, height, conf] = c.map(Number);
    if (level === 1) {
      page.width = width;
      page.height = height;
    } else if (level === 5) {
      const text = c.slice(11).join("\t").trim();
      if (text && conf >= 0) page.words.push({ text, x0: left, y0: top, x1: left + width, y1: top + height, conf });
    }
  }
  return page;
}

/**
 * Tesseract and poppler's `pdftoppm`. Both are small, widely packaged and need no network.
 * `FINANCE_OCR=off` disables it; `FINANCE_OCR_LANGS` picks the languages.
 */
export class TesseractEngine implements OcrEngine {
  private ok?: Promise<boolean>;
  constructor(
    private langs = process.env.FINANCE_OCR_LANGS || "deu+fra+ita+eng",
    private enabled = (process.env.FINANCE_OCR ?? "auto") !== "off",
  ) {}

  available(): Promise<boolean> {
    this.ok ??= (async () => {
      if (!this.enabled || !(await have("tesseract")) || !(await have("pdftoppm"))) return false;
      const { code, out } = await run(["tesseract", "--list-langs"], 10_000);
      if (code !== 0) return false;
      const have_ = new Set(out.split("\n").map((l) => l.trim()));
      return this.langs.split("+").every((l) => have_.has(l));
    })();
    return this.ok;
  }

  async recognise(image: Uint8Array, ext: string): Promise<OcrPage> {
    return withTmp(async (dir) => {
      let file = join(dir, `in.${ext}`);
      await writeFile(file, image);
      if (/^(heic|heif)$/i.test(ext)) {
        if (!(await have("heif-convert"))) throw new Error("HEIC needs heif-convert (libheif) in the image");
        const png = join(dir, "heic.png");
        const r = await run(["heif-convert", file, png]);
        if (r.code !== 0) throw new Error("heif-convert failed");
        file = png;
      }
      const r = await run(["tesseract", file, "stdout", "-l", this.langs, "--psm", "3", "tsv"]);
      if (r.code !== 0) throw new Error("tesseract failed");
      return parseTsv(r.out);
    });
  }

  async rasterisePage(pdf: Uint8Array, page: number) {
    return withTmp(async (dir) => {
      await writeFile(join(dir, "in.pdf"), pdf);
      const base = ["pdftoppm", "-f", String(page), "-l", String(page), "-png", "-singlefile"];
      const outFile = join(dir, "p");
      // Render at OCR_DPI; if that would exceed MAX_RASTER_PX on a side, scale the page down instead.
      let dpi = OCR_DPI;
      const info = await run(["pdfinfo", "-f", String(page), "-l", String(page), join(dir, "in.pdf")]);
      const m = /Page\s+\d+\s+size:\s+([\d.]+) x ([\d.]+) pts/.exec(info.out);
      const longest = m ? Math.max(Number(m[1]), Number(m[2])) : Infinity;
      let cmd: string[];
      if (!m || (longest * OCR_DPI) / PT > MAX_RASTER_PX) {
        cmd = [...base, "-scale-to", String(MAX_RASTER_PX), join(dir, "in.pdf"), outFile];
        dpi = m ? (MAX_RASTER_PX * PT) / longest : OCR_DPI;
      } else cmd = [...base, "-r", String(OCR_DPI), join(dir, "in.pdf"), outFile];
      const r = await run(cmd);
      if (r.code !== 0) throw new Error("pdftoppm failed: " + r.err.slice(0, 200));
      return { bytes: new Uint8Array(await Bun.file(outFile + ".png").arrayBuffer()), ext: "png", dpi };
    });
  }
}

export const defaultEngine = new TesseractEngine();

/** Pixel-space OCR pages to the shared structure, in PDF points with a top-left origin. */
export function toPdfText(pages: OcrPage[], dpi = OCR_DPI, minConf = MIN_CONFIDENCE): PdfText {
  const out: PdfText = { pages: [], words: [] };
  pages.forEach((p, i) => {
    const k = PT / (p.dpi ?? dpi);
    out.pages.push({ width: p.width * k, height: p.height * k });
    for (const w of p.words) {
      if (w.conf < minConf) continue;
      const word: Word = { page: i + 1, text: w.text, x0: w.x0 * k, y0: w.y0 * k, x1: w.x1 * k, y1: w.y1 * k };
      out.words.push(word);
    }
  });
  return out;
}

export function hasTextLayer(pdf: PdfText): boolean {
  return pdf.words.reduce((n, w) => n + w.text.length, 0) >= TEXT_LAYER_MIN_CHARS;
}

export interface Extracted {
  pdf: PdfText;
  /** True when the words came from OCR and may contain misreads. */
  ocr: boolean;
  /** Set when the document needed OCR and could not get it. */
  note?: string;
}

/**
 * Words for a stored file. A PDF with a text layer never touches OCR. An image, or a PDF
 * without text, goes to OCR if the engine is there; otherwise the result is empty with a note.
 * It never throws for OCR reasons: an unsupported type, too many pages or an engine failure
 * gives an empty result with a note, which the caller stores as a review parse.
 */
export async function extractDocument(bytes: Uint8Array, mime: string, engine: OcrEngine = defaultEngine): Promise<Extracted> {
  const empty: PdfText = { pages: [], words: [] };
  if (mime === "application/pdf") {
    const pdf = await extractWords(bytes.slice()); // pdf.js takes ownership of the buffer it is given
    if (hasTextLayer(pdf)) return { pdf, ocr: false };
    const max = maxOcrPages();
    if (pdf.pages.length > max) return { pdf: { pages: pdf.pages, words: [] }, ocr: false, note: `scanned PDF has ${pdf.pages.length} pages; OCR is limited to ${max} (FINANCE_OCR_MAX_PAGES)` };
    try {
      if (!(await engine.available())) return { pdf, ocr: false, note: "scanned PDF without text; OCR engine not available" };
      const ocr: OcrPage[] = [];
      for (let n = 1; n <= pdf.pages.length; n++) {
        const img = await engine.rasterisePage(bytes, n); // one page at a time
        ocr.push({ ...(await engine.recognise(img.bytes, img.ext)), dpi: img.dpi });
      }
      return { pdf: toPdfText(ocr), ocr: true };
    } catch (e) {
      return { pdf: { pages: pdf.pages, words: [] }, ocr: false, note: `OCR failed: ${(e as Error).message}`.slice(0, 300) };
    }
  }
  const ext = IMAGE_EXT[mime.toLowerCase()];
  if (!ext) return { pdf: empty, ocr: false, note: `unsupported file type ${mime.slice(0, 80)}; not sent to OCR` };
  try {
    if (!(await engine.available())) return { pdf: empty, ocr: false, note: "image; OCR engine not available" };
    return { pdf: toPdfText([await engine.recognise(bytes, ext)]), ocr: true };
  } catch (e) {
    return { pdf: empty, ocr: false, note: `OCR failed: ${(e as Error).message}`.slice(0, 300) };
  }
}
