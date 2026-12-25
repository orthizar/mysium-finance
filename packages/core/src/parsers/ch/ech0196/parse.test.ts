/** Sources, refusals and the barcode sheets of eCH-0196. Everything here is synthetic. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { constants, deflateRawSync, deflateSync } from "node:zlib";
import { extractDocument, type OcrEngine } from "../../../ocr";
import type { PdfText } from "../../../pdf";
import type { ParsedEvidence } from "../../common";
import { pdfDoc, type PdfPage, type PdfRect } from "../../../test-support/pdf";
import { kindFor, parse } from "../../index";
import { parseEch0196 } from "./index";
import { assemble, fromBarcodes, type Segment } from "./source";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const zurich: string = fixture("zurich.words").ech.xml;
const attached = (xml: string): PdfText => ({ pages: [], words: [], ech: { xml, from: "attachment" } });
const failures = (xml: string) => parseEch0196(attached(xml)).checks.filter((c) => !c.ok).map((c) => c.name);
const noOcr: OcrEngine = { available: async () => false, recognise: async () => Promise.reject(new Error("no")), rasterisePage: async () => Promise.reject(new Error("no")) };
const extract = (bytes: Uint8Array) => extractDocument(bytes, "application/pdf", noOcr);

describe("totals", () => {
  test("every total is compared exactly, to the decimals it is written with", () => {
    expect(failures(zurich)).toEqual([]);
    // The positions add up to 13456.795: 13456.80 is that sum rounded half up, 13456.79 is not.
    expect(failures(zurich.replace('totalTaxValue="13456.80"', 'totalTaxValue="13456.79"'))).toEqual(["statement: tax value"]);
    expect(failures(zurich.replace('totalTaxValue="13456.80"', 'totalTaxValue="13456.795"'))).toEqual([]);
    expect(failures(zurich.replace('totalTaxValue="13456.80"', 'totalTaxValue="13456.796"'))).toEqual(["statement: tax value"]);
  });

  test("only expenses allow 5-Rappen rounding, and never enough to hide a line", () => {
    const run = (printed: string, lines: string[]) => {
      const list = `<listOfExpenses totalExpenses="${printed}">${lines.map((v) => `<expense expenses="${v}"/>`).join("")}</listOfExpenses>`;
      return parse("ech0196", attached(zurich.replace("</taxStatement>", `${list}</taxStatement>`)))! as ParsedEvidence;
    };
    const ok = (printed: string, lines: string[]) => run(printed, lines).reconciled;
    const two = ["12.00", "8.05"];
    for (const printed of ["20.05", "20.09", "20.01", "20.094"]) expect(ok(printed, two)).toBe(true);
    // Never 5 Rappen or more in total, also not once rounded to Rappen.
    for (const printed of ["20.10", "20.00", "19.99", "20.099", "20.095"]) expect(ok(printed, two)).toBe(false);
    // One line buys half a step.
    expect(ok("10.025", ["10.00"])).toBe(true);
    expect(ok("10.026", ["10.00"])).toBe(false);
    // 40 lines and a printed total 0.95 above them: a line is missing.
    expect(ok("40.95", Array(40).fill("1.00"))).toBe(false);
    expect(ok("40.05", Array(40).fill("1.00"))).toBe(false);
    // Zero lines buy nothing.
    expect(ok("10.02", ["0.00", "0.00"])).toBe(false);
    expect(ok("10.04", ["10.00", "0.00", "0"])).toBe(false);
    expect(ok("0.01", [])).toBe(false);
    // A line that is not rounded to 5 Rappen: only the Rappen rounding of each line, never 2.5.
    expect(ok("10.015", ["10.01"])).toBe(true);
    expect(ok("10.016", ["10.01"])).toBe(false);
    expect(ok("20.02", ["12.01", "8.00"])).toBe(true);
    for (const printed of ["20.021", "20.03", "20.06"]) expect(ok(printed, ["12.01", "8.00"])).toBe(false);
    expect(ok("40.50", [...Array(39).fill("1.00"), "1.01"])).toBe(false);
    // The printed total is the figure reported.
    const r = run("20.09", two);
    expect(r.fields.expenses).toBe(2009);
    expect(r.checks.find((c) => c.name === "expenses")).toMatchObject({ expected: 2009, actual: 2005, tolerance: { rappen: 4 } });
  });

  test("a document that does not add up carries no positions and no totals", () => {
    const r = parseEch0196(attached(zurich.replace('value="2000.00"', 'value="2000.01"')));
    expect(r).toMatchObject({ reconciled: false, holdings: [], fields: {} });
  });

  test.each([
    ['canton="ZH"', 'canton="XX"', "unknown canton code XX"],
    ['minorVersion="22"', 'minorVersion="23"', "unknown eCH-0196 minorVersion 23"],
    ["eCH-0196/2", "eCH-0196/3", "unknown eCH-0196 namespace"],
    ['value="10000.00"', 'value="1e4"', "is not a decimal number"],
    ["<?xml", "<!DOCTYPE x><?xml", "DTD"],
    ["</taxStatement>", "", "Unclosed"],
  ])("%s -> %s is refused by name", (from, to, why) => {
    const r = parseEch0196(attached(zurich.replace(from, to)));
    expect(r.reconciled).toBe(false);
    expect(r.checks[0]!.name).toContain(why);
    expect(r.holdings).toEqual([]);
  });

  test("a printed total that differs from the XML fails", () => {
    const words = fixture("zurich.words").words.map((w: { text: string }) => (w.text === "13'456.80" ? { ...w, text: "13'456.00" } : w));
    const r = parseEch0196({ ...attached(zurich), words });
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["the PDF prints the total tax value"]);
  });

  test("a letter-spaced amount is read as one number, and only as the number it spells", () => {
    const shown = (as: string) => {
      const words = fixture("zurich.words").words.map((w: { text: string }) => (w.text === "13'456.80" ? { ...w, text: as } : w));
      return parseEch0196({ ...attached(zurich), words }).checks.filter((c) => !c.ok).map((c) => c.name);
    };
    expect(shown("1 3 ' 4 5 6 . 8 0")).toEqual([]);
    expect(shown("1 3 4 5 6 . 8 0")).toEqual([]);
    // Another value, and digits that are not one letter-spaced amount, still do not count.
    expect(shown("1 3 4 5 6 . 0 0")).toEqual(["the PDF prints the total tax value"]);
    expect(shown("1 3456 . 8 0")).toEqual(["the PDF prints the total tax value"]);
    expect(shown("9 1 3 4 5 6 . 8 0")).toEqual(["the PDF prints the total tax value"]);
  });
});

test("coins and bullion are in no total, so they are not holdings either", () => {
  // Anything at all as their value would pass the checks.
  const gold = zurich.replace('securityCategory="FUND"', 'securityCategory="COINBULL"').replace('totalTaxValue="3456.80"', 'totalTaxValue="2456.79"').replace('totalTaxValue="13456.80"', 'totalTaxValue="12456.79"');
  const r = parseEch0196({ pages: [], words: [], ech: { xml: gold, from: "attachment" } });
  expect(r.reconciled).toBe(true);
  expect(r.holdings.map((h) => h.account)).toEqual(["222.222"]);
  expect(r.fields.otherAssets).toBe("Muster Fonds 1000.01");
});

test("the namespace is the root element's own, compared exactly", () => {
  const ns = "http://www.ech.ch/xmlns/eCH-0196/2";
  const prefixed = zurich.replace("<taxStatement xmlns=", "<e:taxStatement xmlns:e=").replace("</taxStatement>", "</e:taxStatement>");
  expect(failures(prefixed)).toEqual([]);
  for (const other of [`xmlns="http://example.org/?${ns}"`, `xmlns="${ns}x"`, `xmlns="http://example.org/" other="${ns}"`, `xmlns:unused="${ns}"`])
    expect(failures(zurich.replace(`xmlns="${ns}"`, other))[0]).toContain("unknown eCH-0196 namespace");
});

describe("attachment", () => {
  const printed: PdfPage = { items: ["Steuerauszug 2025", "Total 13'456.80", "Bruttoertrag A 350.00", "Bruttoertrag B 40.13"].map((text, i) => ({ x: 50, y: 100 + 20 * i, text })) };

  test("the XML is read from the PDF and wins over the file name", async () => {
    const { pdf } = await extract(pdfDoc([printed], [{ name: "notes.txt", content: "nothing" }, { name: "statement.xml", content: zurich }]));
    expect(pdf.ech).toEqual({ xml: zurich, from: "attachment" });
    expect(kindFor("tax", pdf)).toBe("ech0196");
    expect(parse(kindFor("tax", pdf), pdf)).toMatchObject({ reconciled: true, doc: "ech0196" });
  });

  test("two different statements attached are refused", async () => {
    const { pdf } = await extract(pdfDoc([printed], [{ name: "a.xml", content: zurich }, { name: "b.xml", content: zurich.replace("ZH", "BE") }]));
    expect(pdf.ech).toMatchObject({ error: expect.stringContaining("several") });
  });

  test("a compressed attachment is not inflated without bound", async () => {
    // 1500 MB of zeros in about 1.5 MB.
    const bomb = pdfDoc([printed], [{ name: "statement.xml", content: flateBomb(1500), filter: "FlateDecode" }]);
    const before = process.memoryUsage().rss;
    const { pdf } = await extract(bomb);
    expect(pdf.ech).toMatchObject({ error: expect.stringContaining("attach") });
    expect(process.memoryUsage().rss - before).toBeLessThan(300 * 1024 * 1024);
  }, 60_000);

  test("a compressed attachment of normal size is read", async () => {
    const content = deflateSync(zurich).toString("latin1");
    const { pdf } = await extract(pdfDoc([printed], [{ name: "statement.xml", content, filter: "FlateDecode" }]));
    expect(pdf.ech).toEqual({ xml: zurich, from: "attachment" });
  });

  test("a PDF without it is left alone", async () => {
    const { pdf } = await extract(pdfDoc([printed]));
    expect(pdf.ech).toBeUndefined();
    expect(kindFor("tax", pdf)).toBe("tax");
  });
});

describe("symbol sequences", () => {
  const data = deflateSync(zurich);
  const parts: Segment[] = [0, 1, 2].map((i) => ({ index: i, count: 3, id: "017001", bytes: data.subarray(i * 300, i === 2 ? data.length : (i + 1) * 300) }));
  const [a, b, c] = parts as [Segment, Segment, Segment];

  test("any order, and duplicates, give the XML", () => expect(assemble([c, a, b, a])).toEqual({ xml: zurich, from: "barcode" }));
  test.each([
    ["missing", [a, c], "symbol 2 of 3 is missing"],
    ["mixed", [a, b, { ...c, id: "555555" }], "mixed"],
    ["conflicting", [a, b, c, { ...b, bytes: a.bytes }], "different content"],
    ["a short sequence without a count", [a, b].map((s) => ({ ...s, count: -1 })), "cannot be decompressed"],
  ])("%s symbols are refused", (_, segments, why) => expect(assemble(segments)).toMatchObject({ error: expect.stringContaining(why) }));

  test("the size after inflating is bounded", () => {
    const bomb = deflateSync(Buffer.alloc(30 * 1024 * 1024));
    expect(assemble([{ index: 0, count: 1, id: "1", bytes: bomb }])).toMatchObject({ error: expect.stringContaining("too large") });
  });
  test("another document's barcodes are not a tax statement", () => expect(assemble([{ index: 0, count: 1, id: "1", bytes: deflateSync("<salaryDeclaration/>") }])).toBeUndefined());
});

/** A zlib stream of `mb` megabytes of zeros as a latin1 string, built without holding them. */
function flateBomb(mb: number): string {
  // One megabyte, repeated as raw deflate blocks: a full flush makes each copy independent.
  const one = deflateRawSync(Buffer.alloc(1024 * 1024), { finishFlush: constants.Z_FULL_FLUSH });
  return Buffer.concat([Buffer.from([0x78, 0x9c]), ...Array<Buffer>(mb).fill(one), Buffer.from([0x03, 0x00, 0, 0, 0, 1])]).toString("latin1");
}

/** Six symbols per landscape page, with the module size of the standard (0.042 x 0.08 cm). */
function sheets(symbols: string[][]): PdfPage[] {
  const pages: PdfPage[] = [];
  symbols.forEach((rows, n) => {
    if (n % 6 === 0) pages.push({ width: 842, height: 595, rects: [] });
    const [left, top] = [40 + (n % 2) * 400, 60 + Math.floor((n % 6) / 2) * 140];
    const rects: PdfRect[] = [];
    rows.forEach((row, y) => {
      for (const bar of row.matchAll(/1+/g)) rects.push({ x: left + bar.index * 1.19, y: top + y * 2.27, w: bar[0].length * 1.19, h: 2.27 });
    });
    pages.at(-1)!.rects!.push(...rects);
  });
  return pages;
}

// Needs poppler's pdftoppm, which the server image has together with OCR.
describe.skipIf(!Bun.which("pdftoppm"))("barcode sheets", () => {
  const { xml, symbols } = fixture("barcode") as { xml: string; symbols: string[][] };
  const summary: PdfPage = { items: ["Steuerauszug 2025", "Total 10'000.00", "Bruttoertrag A 250.00"].map((text, i) => ({ x: 50, y: 100 + 20 * i, text })) };

  test("rendered at 300 dpi and decoded back to the XML", async () => {
    const pages = sheets(symbols);
    expect(pages.length).toBeGreaterThan(1);
    const r = await extractDocument(pdfDoc([summary, ...pages]), "application/pdf", noOcr);
    expect(r).toMatchObject({ ocr: false });
    expect(r.pdf.ech).toEqual({ xml, from: "barcode" });
    expect(parse("ech0196", r.pdf)).toMatchObject({ reconciled: true, fields: { canton: "TI", totalTaxValue: 1_000_000 } });
  }, 60_000);

  test("scanned sheets without any text are read without OCR", async () => {
    const r = await extractDocument(pdfDoc(sheets(symbols)), "application/pdf", noOcr);
    expect(r).toMatchObject({ ocr: false, pdf: { ech: { xml } } });
  }, 60_000);

  test("a missing sheet is refused", async () => {
    const r = await extractDocument(pdfDoc([summary, ...sheets(symbols).slice(1)]), "application/pdf", noOcr);
    expect(r.pdf.ech).toMatchObject({ error: expect.stringContaining("is missing") });
  }, 60_000);
});

describe("without pdftoppm", () => {
  test("a tax statement without attachment goes to review with a note", async () => {
    const r = await extractDocument(pdfDoc([{ items: [{ x: 50, y: 100, text: "Steuerauszug 2025 Muster Bank" }] }]), "application/pdf", noOcr, { render: null });
    expect(r.note).toContain("pdftoppm");
  });

  test("the time limit stops the search", async () => {
    const render = () => Promise.reject(new Error("not reached"));
    const pdf: PdfText = { pages: [{ width: 842, height: 595 }], words: [] };
    expect(await fromBarcodes(pdf, render, Date.now() - 1)).toBeUndefined();
  });
});
