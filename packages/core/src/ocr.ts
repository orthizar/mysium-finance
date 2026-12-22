import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromAttachments, fromBarcodes, looksLikeTaxStatement, mayHaveSheets } from "./parsers/ch/ech0196/source";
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

/** A page's size in PDF points, as pdf.js reports it (rotation applied). */
export interface PageSize {
  width: number;
  height: number;
}

export interface OcrEngine {
  /** False when the binary or the language data is missing; callers then skip OCR. */
  available(): Promise<boolean>;
  /** Recognise one raster image (PNG, JPEG, ...). It must give up by `deadline` (epoch ms). */
  recognise(image: Uint8Array, ext: string, deadline: number): Promise<OcrPage>;
  /**
   * Rasterise one page (1-based) of a PDF of the given size, at OCR_DPI or lower so the longest
   * side stays within MAX_RASTER_PX. `dpi` is the resolution actually used. Pages are done one
   * at a time so that only one PNG is in memory. It must give up by `deadline` (epoch ms).
   */
  rasterisePage(pdf: Uint8Array, page: number, size: PageSize, deadline: number): Promise<{ bytes: Uint8Array; ext: string; dpi: number }>;
}

/** Longest raster side in pixels: A4 at 300 dpi is 3508. A huge MediaBox is scaled down to this. */
export const MAX_RASTER_PX = 4000;
/** Per-subprocess wall-clock limit; a hung tesseract or pdftoppm is killed. */
export const OCR_TIMEOUT_MS = 120_000;
/**
 * Wall-clock budget for all OCR of one document. The parse job's lease is 10 minutes
 * (`jobs.ts`); past it another worker would claim the same file. 8 minutes leaves room for
 * reading the file and writing the parse. Checked between pages, and every subprocess is also
 * killed at the deadline, so 20 pages of slow subprocesses cannot outlive the lease.
 */
export const OCR_DEADLINE_MS = 8 * 60_000;

/** Time left before `deadline` for one subprocess, at most OCR_TIMEOUT_MS; throws when none is left. */
export function timeLeft(deadline: number): number {
  const ms = Math.min(OCR_TIMEOUT_MS, deadline - Date.now());
  if (ms <= 0) throw new Error("OCR deadline reached");
  return ms;
}
/** Pages OCR'd per document before it goes to review instead. */
export function maxOcrPages(): number {
  const n = Number(process.env.FINANCE_OCR_MAX_PAGES);
  return Number.isInteger(n) && n > 0 ? n : 20;
}

/**
 * Image mimes that may reach the OCR engine: the file extension used for each, and the format
 * its first bytes must show. Ingest only stores these (and PDF); TIFF is not accepted there.
 */
const IMAGE_TYPES: Record<string, { ext: string; format: ImageFormat }> = {
  "image/png": { ext: "png", format: "png" },
  "image/jpeg": { ext: "jpg", format: "jpeg" },
  "image/heic": { ext: "heic", format: "heif" },
  "image/heif": { ext: "heif", format: "heif" },
  "image/webp": { ext: "webp", format: "webp" },
};

/** Largest photo, in pixels, sent to OCR. A 48 MP phone photo is refused; 12 MP passes easily. */
export const MAX_IMAGE_PIXELS = 40_000_000;

export type ImageFormat = "png" | "jpeg" | "webp" | "heif";

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number) => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const u32le = (b: Uint8Array, at: number) => u24le(b, at) + b[at + 3]! * 0x1000000;

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "heif"]);

/** The image format from its magic bytes, whatever the file is called. */
export function sniffImage(b: Uint8Array): ImageFormat | undefined {
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  if (b.length >= 16 && ascii(b, 4, 4) === "ftyp") {
    // Major brand, then compatible brands up to the end of the ftyp box.
    const end = Math.min(u32be(b, 0), b.length, 64);
    for (let i = 8; i + 4 <= end; i += i === 8 ? 8 : 4) if (HEIF_BRANDS.has(ascii(b, i, 4))) return "heif";
  }
  return undefined;
}

/** ISO BMFF boxes (HEIF) between `start` and `end`. */
function* bmffBoxes(b: Uint8Array, start: number, end: number): Generator<{ type: string; start: number; end: number }> {
  let i = start;
  while (i + 8 <= end) {
    let size = u32be(b, i);
    let header = 8;
    if (size === 1) {
      if (i + 16 > end) return;
      size = u32be(b, i + 8) * 2 ** 32 + u32be(b, i + 12);
      header = 16;
    } else if (size === 0) size = end - i;
    if (size < header || i + size > end) return;
    yield { type: ascii(b, i + 4, 4), start: i + header, end: i + size };
    i += size;
  }
}

/**
 * Pixel size from the image header, without decoding it: PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X,
 * HEIF: see heifSize. Undefined when the header cannot be read; such a file is not sent to OCR.
 */
export function imageSize(b: Uint8Array, format: ImageFormat): { width: number; height: number } | undefined {
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined);
  if (format === "png") return b.length >= 24 && ascii(b, 12, 4) === "IHDR" ? ok(u32be(b, 16), u32be(b, 20)) : undefined;
  if (format === "jpeg") {
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return undefined;
      const m = b[i + 1]!;
      if (m === 0xff) { i++; continue; } // fill byte
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers without a length
      if (m === 0xd9 || m === 0xda) return undefined; // end of image or scan data before any frame header
      const len = u16be(b, i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return i + 9 <= b.length ? ok(u16be(b, i + 7), u16be(b, i + 5)) : undefined;
      if (len < 2) return undefined;
      i += 2 + len;
    }
    return undefined;
  }
  if (format === "webp") {
    if (b.length < 30) return undefined;
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
    if (chunk === "VP8L" && b[20] === 0x2f) {
      const bits = u32le(b, 21);
      return ok((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === "VP8X") return ok(u24le(b, 24) + 1, u24le(b, 27) + 1);
    return undefined;
  }
  return heifSize(b);
}

/**
 * HEIF size: the `ispe` of the primary item (`pitm`, associated through `ipma`), which is what
 * libheif decodes; a decoy `ispe` on another item cannot stand in for it. The largest `ispe` of
 * any item is returned when it is bigger, so no item over the cap passes either. Undefined when
 * there is no primary item or it has no `ispe`. A grid's output size lives in its item data,
 * which this does not read; the PNG that heif-convert writes is checked again before Tesseract,
 * and heif-convert runs under a memory limit.
 */
function heifSize(b: Uint8Array): { width: number; height: number } | undefined {
  const meta = [...bmffBoxes(b, 0, b.length)].find((x) => x.type === "meta");
  if (!meta) return undefined;
  const children = [...bmffBoxes(b, meta.start + 4, meta.end)]; // meta is a full box: skip version and flags
  const pitm = children.find((x) => x.type === "pitm");
  const iprp = children.find((x) => x.type === "iprp");
  if (!pitm || !iprp || pitm.start + 6 > pitm.end) return undefined;
  const primary = b[pitm.start] === 0 ? u16be(b, pitm.start + 4) : u32be(b, pitm.start + 4);
  const parts = [...bmffBoxes(b, iprp.start, iprp.end)];
  const ipco = parts.find((x) => x.type === "ipco");
  if (!ipco) return undefined;
  // Properties are numbered from 1 in ipco order; keep the ispe ones by number.
  const ispe = new Map<number, { width: number; height: number }>();
  let n = 0;
  for (const p of bmffBoxes(b, ipco.start, ipco.end)) {
    n++;
    if (p.type !== "ispe") continue;
    if (p.start + 12 > p.end) return undefined;
    ispe.set(n, { width: u32be(b, p.start + 4), height: u32be(b, p.start + 8) });
  }
  let own: { width: number; height: number } | undefined;
  for (const ipma of parts.filter((x) => x.type === "ipma")) {
    if (ipma.start + 8 > ipma.end) return undefined;
    const version = b[ipma.start]!;
    const wide = (b[ipma.start + 3]! & 1) === 1;
    let i = ipma.start + 8;
    for (let e = u32be(b, ipma.start + 4); e > 0; e--) {
      if (i + (version < 1 ? 3 : 5) > ipma.end) return undefined;
      const item = version < 1 ? u16be(b, i) : u32be(b, i);
      i += version < 1 ? 2 : 4;
      const count = b[i++]!;
      for (let a = 0; a < count; a++) {
        if (i + (wide ? 2 : 1) > ipma.end) return undefined;
        const index = wide ? u16be(b, i) & 0x7fff : b[i]! & 0x7f;
        i += wide ? 2 : 1;
        if (item === primary && ispe.has(index)) own = ispe.get(index);
      }
    }
  }
  if (!own || !(own.width > 0 && own.height > 0)) return undefined;
  let largest = own;
  for (const s of ispe.values()) if (s.width * s.height > largest.width * largest.height) largest = s;
  return largest;
}

/** Why an image must not reach the engine, or undefined when it may. */
export function refuseImage(bytes: Uint8Array, mime: string): string | undefined {
  const type = IMAGE_TYPES[mime.toLowerCase()];
  if (!type) return `unsupported file type ${mime.slice(0, 80)}; not sent to OCR`;
  const found = sniffImage(bytes);
  if (found !== type.format) return `file content is ${found ?? "not a known image"}, not ${mime}; not sent to OCR`;
  const size = imageSize(bytes, found);
  if (!size) return `could not read the ${found.toUpperCase()} image size; not sent to OCR`;
  if (size.width * size.height > MAX_IMAGE_PIXELS)
    return `image is ${size.width} x ${size.height} pixels; OCR is limited to ${MAX_IMAGE_PIXELS / 1e6} megapixels, not sent to OCR`;
  return undefined;
}

/**
 * The environment of an OCR subprocess. It is built from scratch, never copied from the worker,
 * so DATABASE_URL, tokens and other secrets do not reach a decoder that parses untrusted files.
 * OMP_THREAD_LIMIT=1: Tesseract uses one thread per process, so a scan cannot saturate the host.
 */
export function childEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = { PATH: env.PATH || "/usr/local/bin:/usr/bin:/bin", OMP_THREAD_LIMIT: "1" };
  if (env.TESSDATA_PREFIX) out.TESSDATA_PREFIX = env.TESSDATA_PREFIX;
  return out;
}

/**
 * Address-space limit (KiB) for the HEIF decoder: a 40 MP decode needs a few hundred MB, but
 * libheif threads reserve address space, so many-core hosts may need more. FINANCE_OCR_DECODER_MEM_MB
 * overrides the default of 1024 MB.
 *
 * Residual risk: pdftoppm and tesseract run WITHOUT a memory limit (Tesseract threads reserve
 * large virtual address space, so `ulimit -v` breaks them). They are bounded by the raster size
 * cap, the pixel cap, one thread, the wall-clock deadline and the stdout cap, not by memory.
 */
export function decoderMemoryKiB(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.FINANCE_OCR_DECODER_MEM_MB);
  return (Number.isInteger(mb) && mb >= 64 ? mb : 1024) * 1024;
}

/**
 * Run `cmd` under an address-space limit. If the limit cannot be set, the command does not run
 * unlimited: it exits 125 with a message, and the document goes to review with that note.
 */
const limited = (cmd: string[]) => ["sh", "-c", `ulimit -v ${decoderMemoryKiB()} || { echo "cannot set memory limit" >&2; exit 125; }; exec "$@"`, "sh", ...cmd];

/** Most bytes read from one subprocess stream; beyond it the process is killed. */
export const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

async function readCapped(stream: ReadableStream<Uint8Array>, kill: () => void): Promise<string> {
  const chunks: Uint8Array[] = [];
  let n = 0;
  for await (const c of stream) {
    n += c.length;
    if (n > MAX_OUTPUT_BYTES) {
      kill();
      throw new Error(`subprocess output over ${MAX_OUTPUT_BYTES} bytes`);
    }
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Size of a PNG written by one of our subprocesses, from its IHDR. */
async function pngSize(file: string): Promise<{ width: number; height: number }> {
  const head = new Uint8Array(await Bun.file(file).slice(0, 32).arrayBuffer());
  const size = sniffImage(head) === "png" ? imageSize(head, "png") : undefined;
  if (!size) throw new Error("decoder wrote no readable PNG");
  return size;
}

/** Run a subprocess; it is killed (SIGKILL) and the call rejects when it exceeds `timeoutMs`. */
export async function run(cmd: string[], timeoutMs = OCR_TIMEOUT_MS): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: childEnv() });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    p.kill("SIGKILL");
  }, timeoutMs);
  try {
    const kill = () => p.kill("SIGKILL");
    const [out, err, code] = await Promise.all([readCapped(p.stdout, kill), readCapped(p.stderr, kill), p.exited]);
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
  private ok = false;
  private probing?: Promise<boolean>;
  constructor(
    private langs = process.env.FINANCE_OCR_LANGS || "deu+fra+ita+eng",
    private enabled = (process.env.FINANCE_OCR ?? "auto") !== "off",
  ) {}

  /**
   * Only success is cached. A failed probe (binary missing, slow start, language data being
   * installed) is retried on the next document instead of disabling OCR until a restart.
   */
  available(): Promise<boolean> {
    if (this.ok) return Promise.resolve(true);
    this.probing ??= this.probe()
      .catch(() => false)
      .then((ok) => {
        this.probing = undefined;
        this.ok = ok;
        return ok;
      });
    return this.probing;
  }

  protected async probe(): Promise<boolean> {
    if (!this.enabled || !(await have("tesseract")) || !(await have("pdftoppm"))) return false;
    const { code, out } = await run(["tesseract", "--list-langs"], 10_000);
    if (code !== 0) return false;
    const have_ = new Set(out.split("\n").map((l) => l.trim()));
    return this.langs.split("+").every((l) => have_.has(l));
  }

  async recognise(image: Uint8Array, ext: string, deadline: number): Promise<OcrPage> {
    return withTmp(async (dir) => {
      let file = join(dir, `in.${ext}`);
      await writeFile(file, image);
      if (/^(heic|heif)$/i.test(ext)) {
        if (!(await have("heif-convert"))) throw new Error("HEIC needs heif-convert (libheif) in the image");
        const png = join(dir, "heic.png");
        const r = await run(limited(["heif-convert", file, png]), timeLeft(deadline));
        if (r.code !== 0) throw new Error("heif-convert failed" + (r.code === 125 ? ": " + r.err.slice(0, 100) : ""));
        // The header check before OCR read the primary item's ispe; check what was decoded, too.
        const out = await pngSize(png);
        if (out.width * out.height > MAX_IMAGE_PIXELS) throw new Error(`decoded HEIC is ${out.width} x ${out.height} pixels, over the limit`);
        file = png;
      }
      const r = await run(["tesseract", file, "stdout", "-l", this.langs, "--psm", "3", "tsv"], timeLeft(deadline));
      if (r.code !== 0) throw new Error("tesseract failed");
      return parseTsv(r.out);
    });
  }

  async rasterisePage(pdf: Uint8Array, page: number, size: PageSize, deadline: number) {
    // The page size comes from pdf.js, which already read the document; a page without a usable
    // size fails (and the document goes to review) rather than being read at a guessed dpi.
    const longest = Math.max(size.width, size.height);
    if (!(longest > 0 && Number.isFinite(longest))) throw new Error(`page ${page} has no usable size`);
    return withTmp(async (dir) => {
      await writeFile(join(dir, "in.pdf"), pdf);
      const outFile = join(dir, "p");
      // Always -scale-to: the raster fits in a box of `target` pixels whatever page box poppler
      // uses, even when it disagrees with pdf.js (CropBox, rotation, UserUnit). The target is
      // OCR_DPI for the pdf.js size, at most MAX_RASTER_PX.
      const target = Math.max(1, Math.min(MAX_RASTER_PX, Math.round((longest * OCR_DPI) / PT)));
      const cmd = ["pdftoppm", "-f", String(page), "-l", String(page), "-png", "-singlefile", "-scale-to", String(target), join(dir, "in.pdf"), outFile];
      const r = await run(cmd, timeLeft(deadline));
      if (r.code !== 0) throw new Error("pdftoppm failed: " + r.err.slice(0, 200));
      // The dpi that maps the raster back onto the pdf.js page comes from the pixels actually rendered.
      const out = await pngSize(outFile + ".png");
      if (Math.max(out.width, out.height) > MAX_RASTER_PX) throw new Error(`page ${page} rendered at ${out.width} x ${out.height} pixels, over the limit`);
      const dpi = (Math.max(out.width, out.height) * PT) / longest;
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

/** A page of a PDF as an image at OCR_DPI. */
export type PageRender = (pdf: Uint8Array, page: number, size: PageSize, deadline: number) => Promise<Uint8Array>;

/** Rendering with poppler, which does not need OCR to be switched on; null when it is not installed. */
function popplerRender(): PageRender | null {
  if (!Bun.which("pdftoppm")) return null;
  return async (pdf, page, size, deadline) => (await defaultEngine.rasterisePage(pdf, page, size, deadline)).bytes;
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
export async function extractDocument(
  bytes: Uint8Array,
  mime: string,
  engine: OcrEngine = defaultEngine,
  { budgetMs = OCR_DEADLINE_MS, render = popplerRender() }: { budgetMs?: number; render?: PageRender | null } = {},
): Promise<Extracted> {
  const deadline = Date.now() + budgetMs;
  const empty: PdfText = { pages: [], words: [] };
  if (mime === "application/pdf") {
    const { attachments, ...pdf }: PdfText = await extractWords(bytes.slice()); // pdf.js takes ownership of the buffer it is given
    const attached = attachments && fromAttachments(attachments);
    if (attached) return { pdf: { ...pdf, ech: attached }, ocr: false };
    // Barcode sheets of an e-tax statement carry error-corrected data, so reading them is not OCR.
    let note: string | undefined;
    const text = hasTextLayer(pdf);
    if (mayHaveSheets(text ? pdf : { ...pdf, words: [] })) {
      if (!render) {
        if (text && looksLikeTaxStatement(pdf)) note = "looks like a tax statement without attached XML; reading its barcodes needs pdftoppm";
      } else {
        try {
          const ech = await fromBarcodes(pdf, (n) => render(bytes, n, pdf.pages[n - 1]!, deadline), deadline);
          if (ech) return { pdf: { ...pdf, ech }, ocr: false };
        } catch (e) {
          if (looksLikeTaxStatement(pdf)) note = `reading barcode sheets failed: ${(e as Error).message}`.slice(0, 300);
        }
      }
    }
    if (text) return { pdf, ocr: false, ...(note && { note }) };
    const max = maxOcrPages();
    if (pdf.pages.length > max) return { pdf: { pages: pdf.pages, words: [] }, ocr: false, note: `scanned PDF has ${pdf.pages.length} pages; OCR is limited to ${max} (FINANCE_OCR_MAX_PAGES)` };
    try {
      if (!(await engine.available())) return { pdf, ocr: false, note: "scanned PDF without text; OCR engine not available" };
      const ocr: OcrPage[] = [];
      for (let n = 1; n <= pdf.pages.length; n++) {
        if (Date.now() >= deadline)
          return { pdf: { pages: pdf.pages, words: [] }, ocr: false, note: `OCR stopped at page ${n} of ${pdf.pages.length}: over the time limit per document` };
        const img = await engine.rasterisePage(bytes, n, pdf.pages[n - 1]!, deadline); // one page at a time
        ocr.push({ ...(await engine.recognise(img.bytes, img.ext, deadline)), dpi: img.dpi });
      }
      return { pdf: toPdfText(ocr), ocr: true };
    } catch (e) {
      return { pdf: { pages: pdf.pages, words: [] }, ocr: false, note: `OCR failed: ${(e as Error).message}`.slice(0, 300) };
    }
  }
  const refused = refuseImage(bytes, mime);
  if (refused) return { pdf: empty, ocr: false, note: refused };
  try {
    if (!(await engine.available())) return { pdf: empty, ocr: false, note: "image; OCR engine not available" };
    return { pdf: toPdfText([await engine.recognise(bytes, IMAGE_TYPES[mime.toLowerCase()]!.ext, deadline)]), ocr: true };
  } catch (e) {
    return { pdf: empty, ocr: false, note: `OCR failed: ${(e as Error).message}`.slice(0, 300) };
  }
}
