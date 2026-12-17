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
  words: { text: string; x0: number; y0: number; x1: number; y1: number; conf: number }[];
}

export interface OcrEngine {
  /** False when the binary or the language data is missing; callers then skip OCR. */
  available(): Promise<boolean>;
  /** Recognise one raster image (PNG, JPEG, ...). */
  recognise(image: Uint8Array, ext: string): Promise<OcrPage>;
  /** Rasterise every page of a PDF at OCR_DPI, in page order. */
  rasterise(pdf: Uint8Array): Promise<{ bytes: Uint8Array; ext: string }[]>;
}

async function run(cmd: string[], timeoutMs = 120_000): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", killSignal: "SIGKILL", timeout: timeoutMs });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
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

  async rasterise(pdf: Uint8Array) {
    return withTmp(async (dir) => {
      await writeFile(join(dir, "in.pdf"), pdf);
      const r = await run(["pdftoppm", "-r", String(OCR_DPI), "-png", join(dir, "in.pdf"), join(dir, "p")]);
      if (r.code !== 0) throw new Error("pdftoppm failed: " + r.err.slice(0, 200));
      const names = (await readdir(dir)).filter((n) => /^p-\d+\.png$/.test(n)).sort();
      return Promise.all(names.map(async (n) => ({ bytes: new Uint8Array(await Bun.file(join(dir, n)).arrayBuffer()), ext: "png" })));
    });
  }
}

export const defaultEngine = new TesseractEngine();

/** Pixel-space OCR pages to the shared structure, in PDF points with a top-left origin. */
export function toPdfText(pages: OcrPage[], dpi = OCR_DPI, minConf = MIN_CONFIDENCE): PdfText {
  const k = PT / dpi;
  const out: PdfText = { pages: [], words: [] };
  pages.forEach((p, i) => {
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
 */
export async function extractDocument(bytes: Uint8Array, mime: string, engine: OcrEngine = defaultEngine): Promise<Extracted> {
  const isPdf = mime === "application/pdf";
  if (isPdf) {
    const pdf = await extractWords(bytes.slice()); // pdf.js takes ownership of the buffer it is given
    if (hasTextLayer(pdf)) return { pdf, ocr: false };
    if (!(await engine.available())) return { pdf, ocr: false, note: "scanned PDF without text; OCR engine not available" };
    const pages = await engine.rasterise(bytes);
    const ocr = await Promise.all(pages.map((p) => engine.recognise(p.bytes, p.ext)));
    return { pdf: toPdfText(ocr), ocr: true };
  }
  const empty: PdfText = { pages: [], words: [] };
  if (!(await engine.available())) return { pdf: empty, ocr: false, note: "image; OCR engine not available" };
  const ext = mime.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
  return { pdf: toPdfText([await engine.recognise(bytes, ext)]), ocr: true };
}
