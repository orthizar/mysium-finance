import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractDocument, hasTextLayer, parseTsv, run, TesseractEngine, toPdfText, type OcrEngine, type OcrPage } from "./ocr";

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
    const yes = await extractDocument(new Uint8Array(4), "image/jpeg", fake(true));
    expect(yes.ocr).toBe(true);
    expect(yes.pdf.words).toHaveLength(6);
    const no = await extractDocument(new Uint8Array(4), "image/jpeg", fake(false));
    expect(no.pdf.words).toHaveLength(0);
    expect(no.note).toContain("not available");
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
    for (const mime of ["application/octet-stream", "image/svg+xml", "text/html", "image/gif", ""]) {
      const { e, calls } = spy();
      const r = await extractDocument(new Uint8Array(4), mime, e);
      expect(r.ocr).toBe(false);
      expect(r.note).toContain("unsupported");
      expect(calls.recognise).toBe(0);
    }
    for (const mime of ["image/png", "image/jpeg", "image/heic", "image/heif", "image/webp", "image/tiff"]) {
      const { e, calls } = spy();
      expect((await extractDocument(new Uint8Array(4), mime, e)).ocr).toBe(true);
      expect(calls.recognise).toBe(1);
    }
  });

  test("an engine failure becomes a note, not a throw", async () => {
    const { e } = spy({ recognise: async () => { throw new Error("tesseract failed"); } });
    const r = await extractDocument(new Uint8Array(4), "image/png", e);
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

  test("a hung subprocess is killed at the timeout", async () => {
    const t = Date.now();
    await expect(run(["sleep", "30"], 200)).rejects.toThrow("timed out");
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

/** Two blank pages, no text layer. */
function twoPagePdf(): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
  ];
  let out = "%PDF-1.4\n";
  const off: number[] = [];
  objs.forEach((o, i) => {
    off.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 5\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return new TextEncoder().encode(out);
}

const real = new TesseractEngine();
const ready = await real.available();

describe.skipIf(!ready)("Tesseract on synthetic scans", () => {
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
