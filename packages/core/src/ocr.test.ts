import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  childEnv,
  decoderMemoryKiB,
  MAX_OUTPUT_BYTES,
  extractDocument,
  hasTextLayer,
  imageSize,
  MAX_IMAGE_PIXELS,
  OCR_TIMEOUT_MS,
  parseTsv,
  refuseImage,
  run,
  sniffImage,
  TesseractEngine,
  timeLeft,
  toPdfText,
  type OcrEngine,
  type OcrPage,
} from "./ocr";

/** Minimal image headers: enough for the magic bytes and the size, no pixel data. */
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const asc = (s: string) => [...s].map((c) => c.charCodeAt(0));
const box = (type: string, body: number[]) => [...be32(8 + body.length), ...asc(type), ...body];
const img = {
  png: (w: number, h: number) => new Uint8Array([0x89, ...asc("PNG"), 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), ...asc("IHDR"), ...be32(w), ...be32(h), 8, 2, 0, 0, 0]),
  // SOI, an APP1 segment (as EXIF would be), SOF0 with the size, EOI.
  jpeg: (w: number, h: number) =>
    new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 6, 1, 2, 3, 4, 0xff, 0xc0, 0, 17, 8, ...be32((h << 16) | w).slice(0, 4), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]),
  webp: (chunk: "VP8 " | "VP8L" | "VP8X", w: number, h: number) => {
    const head = [...asc("RIFF"), 0, 0, 0, 0, ...asc("WEBP"), ...asc(chunk), 0, 0, 0, 0];
    if (chunk === "VP8 ") return new Uint8Array([...head, 0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h), 0, 0]);
    if (chunk === "VP8L") {
      const bits = (w - 1) | ((h - 1) << 14);
      return new Uint8Array([...head, 0x2f, bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255, 0, 0, 0, 0, 0]);
    }
    return new Uint8Array([...head, 0, 0, 0, 0, ...le24(w - 1), ...le24(h - 1), 0, 0]);
  },
  /**
   * ftyp, then meta with pitm (primary item 1) and iprp: ipco holds a 512x512 tile ispe (property 1)
   * and the full-size ispe (property 2); ipma gives item 1 property 2 and tile item 2 property 1,
   * as iPhones write them. `primaryProps` overrides what item 1 is associated with; `wide` uses
   * 16-bit property indices (ipma flags bit 0).
   */
  heic: (w: number, h: number, o: { primaryProps?: number[]; pitm?: boolean; wide?: boolean } = {}) => {
    const ispe = (a: number, b: number) => box("ispe", [0, 0, 0, 0, ...be32(a), ...be32(b)]);
    const idx = (n: number) => (o.wide ? [0x80 | (n >> 8), n & 255] : [0x80 | n]);
    const entry = (item: number, props: number[]) => [(item >> 8) & 255, item & 255, props.length, ...props.flatMap(idx)];
    const ipma = box("ipma", [0, 0, 0, o.wide ? 1 : 0, ...be32(2), ...entry(1, o.primaryProps ?? [2]), ...entry(2, [1])]);
    const pitm = o.pitm === false ? [] : box("pitm", [0, 0, 0, 0, 0, 1]);
    const meta = box("meta", [0, 0, 0, 0, ...box("hdlr", [0, 0, 0, 0]), ...pitm, ...box("iprp", [...box("ipco", [...ispe(512, 512), ...ispe(w, h)]), ...ipma])]);
    return new Uint8Array([...box("ftyp", [...asc("heic"), 0, 0, 0, 0, ...asc("mif1"), ...asc("heic")]), ...meta, ...box("mdat", [1, 2, 3])]);
  },
};

/** A one-page text PDF (Helvetica), built by hand so no tool is needed to make it. */
function textPdf(lines: string[]): Uint8Array {
  const body = lines.map((l, i) => `BT /F1 18 Tf 60 ${740 - i * 30} Td (${l}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    // Explicit widths: pdf.js then needs no bundled standard-font data to place the words.
    `<< /Type /Font /Subtype /Type1 /BaseFont /SyntheticSans /FirstChar 32 /LastChar 126 /Widths [${Array(95).fill(556).join(" ")}] >>`,
  ];
  let out = "%PDF-1.4\n";
  const off: number[] = [];
  objs.forEach((o, i) => {
    off.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return new TextEncoder().encode(out);
}

/** Wrap a JPEG in a PDF page with no text layer: what a scanner produces. */
function imagePdf(jpeg: Uint8Array, w: number, h: number): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const off: number[] = [];
  let len = 0;
  const push = (b: Uint8Array | string) => {
    const u = typeof b === "string" ? enc.encode(b) : b;
    parts.push(u);
    len += u.length;
  };
  const content = "q 595 0 0 842 0 0 cm /Im Do Q";
  push("%PDF-1.4\n");
  const obj = (n: number, d: string, stream?: Uint8Array) => {
    off[n] = len;
    push(`${n} 0 obj\n${d}\n`);
    if (stream) {
      push("stream\n");
      push(stream);
      push("\nendstream\n");
    }
    push("endobj\n");
  };
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /XObject << /Im 5 0 R >> >> >>");
  obj(4, `<< /Length ${content.length} >>`, enc.encode(content));
  obj(5, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  const x = len;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(off[n]).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`);
  const out = new Uint8Array(len);
  let p = 0;
  for (const b of parts) (out.set(b, p), (p += b.length));
  return out;
}

const LINES = ["Kontoauszug MUSTER ANNA", "Saldo 1234.50 Total 99.90", "Pizzeria Roma 45.00"];

describe("parseTsv", () => {
  test("keeps words, drops blanks, reads the page size", () => {
    const tsv = [
      "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
      "1\t1\t0\t0\t0\t0\t0\t0\t2480\t3508\t-1\t",
      "5\t1\t1\t1\t1\t1\t100\t200\t300\t50\t96.5\tSaldo",
      "5\t1\t1\t1\t1\t2\t420\t200\t10\t50\t-1\t ",
    ].join("\n");
    const p = parseTsv(tsv);
    expect(p.width).toBe(2480);
    expect(p.words).toEqual([{ text: "Saldo", x0: 100, y0: 200, x1: 400, y1: 250, conf: 96.5 }]);
  });
});

describe("image headers", () => {
  test("sniffs the format and reads the size without decoding", () => {
    expect(sniffImage(img.png(1, 1))).toBe("png");
    expect(sniffImage(img.jpeg(1, 1))).toBe("jpeg");
    expect(sniffImage(img.webp("VP8 ", 1, 1))).toBe("webp");
    expect(sniffImage(img.heic(1, 1))).toBe("heif");
    expect(sniffImage(textPdf(LINES))).toBeUndefined();
    expect(imageSize(img.png(2480, 3508), "png")).toEqual({ width: 2480, height: 3508 });
    expect(imageSize(img.jpeg(4032, 3024), "jpeg")).toEqual({ width: 4032, height: 3024 });
    expect(imageSize(img.webp("VP8 ", 1024, 768), "webp")).toEqual({ width: 1024, height: 768 });
    expect(imageSize(img.webp("VP8L", 1024, 768), "webp")).toEqual({ width: 1024, height: 768 });
    expect(imageSize(img.webp("VP8X", 1024, 768), "webp")).toEqual({ width: 1024, height: 768 });
    // The primary item (the full-size grid), not the 512x512 tile; with 8 or 16 bit property indices.
    expect(imageSize(img.heic(4032, 3024), "heif")).toEqual({ width: 4032, height: 3024 });
    expect(imageSize(img.heic(4032, 3024, { wide: true }), "heif")).toEqual({ width: 4032, height: 3024 });
  });

  test("a HEIF size comes from the primary item; without one it is unreadable", () => {
    // Primary item associated only with the small tile ispe: the larger item is still counted.
    expect(imageSize(img.heic(8064, 6048, { primaryProps: [1] }), "heif")).toEqual({ width: 8064, height: 6048 });
    // No primary item, or a primary item without an ispe: refused, not sized from another item.
    expect(imageSize(img.heic(100, 100, { pitm: false }), "heif")).toBeUndefined();
    expect(imageSize(img.heic(100, 100, { primaryProps: [] }), "heif")).toBeUndefined();
    expect(refuseImage(img.heic(100, 100, { primaryProps: [] }), "image/heic")).toContain("could not read");
  });
});

describe("toPdfText", () => {
  test("converts 300 dpi pixels to points and drops low-confidence words", () => {
    const page: OcrPage = {
      width: 2480,
      height: 3508,
      words: [
        { text: "Saldo", x0: 300, y0: 600, x1: 600, y1: 660, conf: 95 },
        { text: "l2O", x0: 700, y0: 600, x1: 800, y1: 660, conf: 10 },
      ],
    };
    const r = toPdfText([page]);
    expect(r.words).toHaveLength(1);
    expect(r.words[0]).toMatchObject({ page: 1, text: "Saldo", x0: 72, y1: 158.4 });
    expect(Math.round(r.pages[0].width)).toBe(595);
  });
});

describe("extractDocument with a fake engine", () => {
  const page: OcrPage = { width: 2480, height: 3508, words: Array.from({ length: 6 }, (_, i) => ({ text: `w${i}`, x0: i * 100, y0: 0, x1: i * 100 + 50, y1: 40, conf: 90 })) };
  const fake = (ok: boolean): OcrEngine => ({
    available: async () => ok,
    recognise: async () => page,
    rasterisePage: async () => ({ bytes: new Uint8Array(1), ext: "png", dpi: 300 }),
  });

  test("a PDF with a text layer never uses OCR", async () => {
    const boom: OcrEngine = { available: async () => { throw new Error("used"); }, recognise: async () => page, rasterisePage: async () => { throw new Error("used"); } };
    const r = await extractDocument(textPdf(LINES), "application/pdf", boom);
    expect(r.ocr).toBe(false);
    expect(hasTextLayer(r.pdf)).toBe(true);
  });

  test("an image uses OCR when available, and is empty with a note when not", async () => {
    const yes = await extractDocument(img.jpeg(100, 100), "image/jpeg", fake(true));
    expect(yes.ocr).toBe(true);
    expect(yes.pdf.words).toHaveLength(6);
    const no = await extractDocument(img.jpeg(100, 100), "image/jpeg", fake(false));
    expect(no.pdf.words).toHaveLength(0);
    expect(no.note).toContain("not available");
    expect(no.unread).toBe(true);
  });
});

describe("limits and failures", () => {
  const page: OcrPage = { width: 100, height: 100, words: [] };
  const spy = (over: Partial<OcrEngine> = {}) => {
    const calls = { recognise: 0, raster: [] as number[] };
    const e: OcrEngine = {
      available: async () => true,
      recognise: async () => (calls.recognise++, page),
      rasterisePage: async (_p, n) => (calls.raster.push(n), { bytes: new Uint8Array(1), ext: "png", dpi: 300 }),
      ...over,
    };
    return { e, calls };
  };
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const blank = () => imagePdf(jpeg, 1, 1);

  test("mimes that are not images or PDFs never reach the engine", async () => {
    for (const mime of ["application/octet-stream", "image/svg+xml", "text/html", "image/gif", "image/tiff", ""]) {
      const { e, calls } = spy();
      const r = await extractDocument(img.png(10, 10), mime, e);
      expect(r.ocr).toBe(false);
      expect(r.note).toContain("unsupported");
      expect(calls.recognise).toBe(0);
    }
    const ok: [string, Uint8Array][] = [
      ["image/png", img.png(100, 100)],
      ["image/jpeg", img.jpeg(100, 100)],
      ["image/heic", img.heic(4032, 3024)],
      ["image/heif", img.heic(4032, 3024)],
      ["image/webp", img.webp("VP8 ", 100, 100)],
    ];
    for (const [mime, bytes] of ok) {
      const { e, calls } = spy();
      expect((await extractDocument(bytes, mime, e)).ocr).toBe(true);
      expect(calls.recognise).toBe(1);
    }
  });

  test("an image whose bytes do not match its declared type never reaches the engine", async () => {
    const cases: [string, Uint8Array][] = [
      ["image/png", img.jpeg(100, 100)],
      ["image/jpeg", new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")],
      ["image/webp", textPdf(LINES)],
      ["image/heic", img.png(100, 100)],
      ["image/png", new Uint8Array(4)],
    ];
    for (const [mime, bytes] of cases) {
      const { e, calls } = spy();
      const r = await extractDocument(bytes, mime, e);
      expect(r.ocr).toBe(false);
      expect(r.note).toContain("not sent to OCR");
      expect(calls.recognise).toBe(0);
    }
  });

  test("a photo over the pixel cap never reaches the engine", async () => {
    const big: [string, Uint8Array][] = [
      ["image/png", img.png(8000, 6000)],
      ["image/jpeg", img.jpeg(8064, 6048)],
      ["image/webp", img.webp("VP8L", 16000, 16000)],
      ["image/webp", img.webp("VP8X", 9000, 9000)],
      ["image/heic", img.heic(8064, 6048)],
    ];
    for (const [mime, bytes] of big) {
      const { e, calls } = spy();
      const r = await extractDocument(bytes, mime, e);
      expect(r.note).toContain("megapixels");
      expect(calls.recognise).toBe(0);
    }
    // A header that cannot be read is refused too, rather than guessed.
    expect(refuseImage(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]), "image/jpeg")).toContain("could not read");
    expect(refuseImage(img.png(6000, 6000), "image/png")).toBeUndefined();
    expect(6000 * 6000).toBeLessThan(MAX_IMAGE_PIXELS);
  });

  test("an engine failure becomes a note, not a throw", async () => {
    const { e } = spy({ recognise: async () => { throw new Error("tesseract failed"); } });
    const r = await extractDocument(img.png(100, 100), "image/png", e);
    expect(r.note).toContain("OCR failed");
    expect(r.pdf.words).toHaveLength(0);
    const r2 = await extractDocument(blank(), "application/pdf", e);
    expect(r2.note).toContain("OCR failed");
  });

  test("a scanned PDF over the page cap is not rasterised", async () => {
    process.env.FINANCE_OCR_MAX_PAGES = "1";
    try {
      const two = twoPagePdf();
      const { e, calls } = spy();
      const r = await extractDocument(two, "application/pdf", e);
      expect(r.note).toContain("limited to 1");
      expect(r.pdf.words).toHaveLength(0);
      expect(calls.raster).toEqual([]);
      process.env.FINANCE_OCR_MAX_PAGES = "2";
      const ok = await extractDocument(two, "application/pdf", e);
      expect(ok.ocr).toBe(true);
      expect(calls.raster).toEqual([1, 2]);
    } finally {
      delete process.env.FINANCE_OCR_MAX_PAGES;
    }
  });

  test("a slow scan stops at the per-document deadline, between pages", async () => {
    const deadlines: number[] = [];
    const sizes: unknown[] = [];
    const { e } = spy({
      rasterisePage: async (_p, _n, size, deadline) => (sizes.push(size), deadlines.push(deadline), { bytes: new Uint8Array(1), ext: "png", dpi: 300 }),
      recognise: async (_b, _x, deadline) => (deadlines.push(deadline), await Bun.sleep(60), page),
    });
    const t = Date.now();
    const r = await extractDocument(blankPdf(10), "application/pdf", e, { budgetMs: 150, render: null });
    expect(r.note).toMatch(/OCR stopped at page \d+ of 10: over the time limit/);
    expect(r.pdf.words).toHaveLength(0);
    expect(sizes.length).toBeLessThan(10);
    expect(Date.now() - t).toBeLessThan(1000);
    // Every engine call got the same absolute deadline, so its subprocesses are killed by then too.
    expect(new Set(deadlines).size).toBe(1);
    expect(deadlines[0]).toBeLessThanOrEqual(t + 200);
    // The page size comes from pdf.js, in points.
    expect(sizes[0]).toEqual({ width: 595, height: 842 });
    expect(deadlines).toHaveLength(2 * sizes.length);
  });

  test("a subprocess never gets more time than the deadline leaves", () => {
    expect(timeLeft(Date.now() + 10 * 60_000)).toBe(OCR_TIMEOUT_MS);
    expect(timeLeft(Date.now() + 5_000)).toBeLessThanOrEqual(5_000);
    expect(() => timeLeft(Date.now() - 1)).toThrow("deadline");
  });

  test("a page without a usable size fails with a note instead of a guessed dpi", async () => {
    const engine = new TesseractEngine("eng", true);
    await expect(engine.rasterisePage(new Uint8Array(1), 1, { width: 0, height: Number.NaN }, Date.now() + 1000)).rejects.toThrow("no usable size");
  });

  test("a subprocess does not inherit the worker's secrets", async () => {
    const before = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgres://finance:synthetic@db/finance";
    process.env.FINANCE_INTERNAL_TOKEN = "synthetic-token";
    try {
      const { out } = await run(["env"]);
      expect(out).not.toContain("DATABASE_URL");
      expect(out).not.toContain("synthetic");
      expect(out).toContain("OMP_THREAD_LIMIT=1");
      expect(Object.keys(childEnv({ PATH: "/bin", DATABASE_URL: "x", HOME: "/root", TESSDATA_PREFIX: "/t" })).sort()).toEqual(["OMP_THREAD_LIMIT", "PATH", "TESSDATA_PREFIX"]);
    } finally {
      if (before === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = before;
      delete process.env.FINANCE_INTERNAL_TOKEN;
    }
  });

  test("only a successful engine probe is cached", async () => {
    class Probed extends TesseractEngine {
      answers = [false, true];
      probes = 0;
      protected override async probe() {
        this.probes++;
        await Bun.sleep(5);
        return this.answers.shift() ?? false;
      }
    }
    const e = new Probed();
    expect(await Promise.all([e.available(), e.available()])).toEqual([false, false]);
    expect(e.probes).toBe(1); // concurrent callers share one probe
    expect(await e.available()).toBe(true); // a failure is retried
    expect(await e.available()).toBe(true);
    expect(e.probes).toBe(2); // success is cached
  });

  test("temp files are removed on failure and at the deadline", async () => {
    const root = await mkdtemp(join(tmpdir(), "ocr-tmp-root-"));
    const before = process.env.TMPDIR;
    process.env.TMPDIR = root;
    try {
      const engine = new TesseractEngine("eng", true);
      // Garbage that pdftoppm rejects (or a missing binary): the call fails, the directory must still go.
      await expect(engine.rasterisePage(new TextEncoder().encode("not a pdf"), 1, { width: 595, height: 842 }, Date.now() + 30_000)).rejects.toThrow();
      // The deadline has passed before any subprocess starts.
      await expect(engine.rasterisePage(blankPdf(1), 1, { width: 595, height: 842 }, Date.now() - 1)).rejects.toThrow("deadline");
      await expect(engine.recognise(img.png(10, 10), "png", Date.now() - 1)).rejects.toThrow("deadline");
      expect(await readdir(root)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a subprocess that floods stdout is killed and fails", async () => {
    const t = Date.now();
    await expect(run(["yes"], 60_000)).rejects.toThrow(`over ${MAX_OUTPUT_BYTES} bytes`);
    expect(Date.now() - t).toBeLessThan(20_000);
  });

  test("the decoder memory limit is configurable with a safe default", () => {
    expect(decoderMemoryKiB({})).toBe(1024 * 1024);
    expect(decoderMemoryKiB({ FINANCE_OCR_DECODER_MEM_MB: "2048" })).toBe(2048 * 1024);
    for (const bad of ["0", "-5", "abc", "1.5", "8"]) expect(decoderMemoryKiB({ FINANCE_OCR_DECODER_MEM_MB: bad })).toBe(1024 * 1024);
  });

  test("a hung subprocess is killed at the timeout", async () => {
    const t = Date.now();
    await expect(run(["sleep", "30"], 200)).rejects.toThrow("timed out");
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

/** Two blank pages, no text layer. */
const twoPagePdf = () => blankPdf(2);

/** `n` blank pages (A4 unless `box` says otherwise), no text layer. */
function blankPdf(n: number, box = "0 0 595 842"): Uint8Array {
  const kids = Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(" ");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`,
    ...Array.from({ length: n }, () => `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] >>`),
  ];
  let out = "%PDF-1.4\n";
  const off: number[] = [];
  objs.forEach((o, i) => {
    off.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return new TextEncoder().encode(out);
}

describe.skipIf(!Bun.which("pdftoppm"))("rasterising with pdftoppm", () => {
  const engine = new TesseractEngine("eng", true);
  const raster = (pdf: Uint8Array, size: { width: number; height: number }) => engine.rasterisePage(pdf, 1, size, Date.now() + 30_000);
  const dims = (png: Uint8Array) => imageSize(png, "png")!;

  test("an A4 page renders at 300 dpi, the dpi read back from the raster", async () => {
    const r = await raster(blankPdf(1), { width: 595, height: 842 });
    expect(Math.max(dims(r.bytes).width, dims(r.bytes).height)).toBe(3508);
    expect(Math.round(r.dpi)).toBe(300);
  });

  test("a huge page is scaled down to the cap", async () => {
    const r = await raster(blankPdf(1, "0 0 14400 14400"), { width: 14400, height: 14400 });
    expect(dims(r.bytes)).toEqual({ width: 4000, height: 4000 });
    expect(r.dpi).toBeCloseTo(20, 5);
  });

  test("a page box that disagrees with the size from pdf.js still cannot render past the cap", async () => {
    // 200 x 200 inches for poppler, 100 x 100 points for pdf.js: at 300 dpi that would be 60000 px.
    const r = await raster(blankPdf(1, "0 0 14400 14400"), { width: 100, height: 100 });
    const d = dims(r.bytes);
    expect(Math.max(d.width, d.height)).toBeLessThanOrEqual(417);
    expect(r.dpi).toBeCloseTo((Math.max(d.width, d.height) * 72) / 100, 5);
  });
});

const real = new TesseractEngine();
const engineReady = await real.available();

/**
 * The synthetic scan is made by rendering `textPdf`, whose font is not embedded, so poppler needs
 * a system font to draw it. Images without fonts (the server image has none) render blank pages.
 * Probe for that instead of failing, and say so in the test name: a skip is never silent.
 */
async function rendersText(): Promise<boolean> {
  if (!engineReady) return false;
  const dir = await mkdtemp(join(tmpdir(), "ocr-font-probe-"));
  try {
    await writeFile(join(dir, "t.pdf"), textPdf(LINES));
    const r = Bun.spawn(["pdftoppm", "-gray", "-r", "50", "-singlefile", join(dir, "t.pdf"), join(dir, "o")], { stdout: "ignore", stderr: "ignore" });
    if ((await r.exited) !== 0) return false;
    const pgm = new Uint8Array(await readFile(join(dir, "o.pgm")));
    return pgm.some((v, i) => i > 20 && v < 128); // any dark pixel after the PGM header
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const ready = await rendersText();
if (!ready) console.warn(`ocr.test: Tesseract scan tests SKIPPED (${!engineReady ? "tesseract, pdftoppm or language data missing" : "no system font to render the synthetic page"})`);
const skipReason = !engineReady ? "tesseract, pdftoppm or language data missing" : "no system font to render the synthetic page";

describe.skipIf(!ready)(`Tesseract on synthetic scans${ready ? "" : ` (SKIPPED: ${skipReason})`}`, () => {
  async function scan(): Promise<{ png: Uint8Array; jpeg: Uint8Array }> {
    const dir = await mkdtemp(join(tmpdir(), "ocr-test-"));
    try {
      await writeFile(join(dir, "t.pdf"), textPdf(LINES));
      const sh = (a: string[]) => Bun.spawn(a, { stdout: "ignore", stderr: "ignore" }).exited;
      await sh(["pdftoppm", "-scale-to-x", "1240", "-scale-to-y", "1754", "-png", "-singlefile", join(dir, "t.pdf"), join(dir, "o")]);
      await sh(["pdftoppm", "-scale-to-x", "1240", "-scale-to-y", "1754", "-jpeg", "-singlefile", join(dir, "t.pdf"), join(dir, "o")]);
      return { png: new Uint8Array(await readFile(join(dir, "o.png"))), jpeg: new Uint8Array(await readFile(join(dir, "o.jpg"))) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const text = (r: { pdf: { words: { text: string }[] } }) => r.pdf.words.map((w) => w.text).join(" ");

  test("a PNG photo gives positioned words", async () => {
    const { png } = await scan();
    const r = await extractDocument(png, "image/png", real);
    expect(r.ocr).toBe(true);
    expect(text(r)).toContain("1234.50");
    expect(text(r)).toContain("Pizzeria");
    const w = r.pdf.words.find((x) => x.text === "Pizzeria")!;
    expect(w.y0).toBeGreaterThan(r.pdf.words.find((x) => x.text === "Kontoauszug")!.y0);
    expect(w.x1).toBeGreaterThan(w.x0);
  });

  test("an image-only PDF is rasterised and read", async () => {
    const { jpeg } = await scan();
    const r = await extractDocument(imagePdf(jpeg, 1240, 1754), "application/pdf", real);
    expect(r.ocr).toBe(true);
    expect(text(r)).toContain("45.00");
    expect(Math.round(r.pdf.pages[0].width)).toBe(595);
  });
});
