import type { BlobStore } from "@finance/core";
import { expect, test } from "bun:test";
import { zipSync } from "fflate";
import { ingest, isCamt053, MAX_ZIP_ENTRIES, MAX_ZIP_LISTED, sniff, zipBudget, type Ingested, type ZipBudget } from "./ingest";

const xml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"></Document>`;

test("sniff finds camt.053 behind a long leading comment", () => {
  const b = new TextEncoder().encode(`<?xml version="1.0"?><!-- ${"x".repeat(10000)} -->${xml}`);
  expect(isCamt053(b)).toBe(true);
});

test("sniff handles UTF-16 with a BOM", () => {
  const b = new Uint8Array(2 + xml.length * 2);
  b.set([0xff, 0xfe]);
  for (let i = 0; i < xml.length; i++) b[2 + i * 2] = xml.charCodeAt(i);
  expect(isCamt053(b)).toBe(true);
});

test("sniff rejects other XML", () => {
  expect(isCamt053(new TextEncoder().encode("<a/>"))).toBe(false);
});

test("sniff honours a declared ISO-8859-1 encoding and refuses an unknown one", () => {
  const latin = `<?xml version="1.0" encoding="ISO-8859-1"?><!-- Zürich --><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"/>`;
  expect(isCamt053(Uint8Array.from(latin, (c) => c.charCodeAt(0)))).toBe(true);
  expect(isCamt053(new TextEncoder().encode(latin.replace("ISO-8859-1", "x-nonsense")))).toBe(false);
});

const text = (s: string) => new TextEncoder().encode(s);

test("content is sniffed from the bytes, not from the name", () => {
  const type = (b: Uint8Array) => sniff(b)?.mime;
  expect(type(text("%PDF-1.7"))).toBe("application/pdf");
  expect(type(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(type(Uint8Array.from([0, 0, 0, 16, ...text("ftypheic"), 0, 0, 0, 0]))).toBe("image/heic");
  expect(type(zipSync({ a: text("a") }))).toBe("application/zip");
  expect(type(text('<?xml version="1.0"?><a/>'))).toBe("application/xml");
  expect(type(text(`<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"/>`))).toBe("application/xml");
  expect(type(text("Datum;Text;Betrag\n01.01.2025;Pizzeria Roma;-12.00\n"))).toBe("text/csv");
  expect(type(Uint8Array.from("Datum;Empfänger\n1;Zürich", (c) => c.charCodeAt(0)))).toBe("text/csv");
  expect(type(text("<a/>"))).toBeUndefined();
  expect(type(text("<html><body>x</body></html>"))).toBeUndefined();
  expect(type(text("hello"))).toBeUndefined();
  expect(type(Uint8Array.from([0x4d, 0x5a, 0, 1, 2]))).toBeUndefined();
});

// Refusals happen before the database and the store are touched.
const refused = (name: string, bytes: Uint8Array): Promise<Ingested[]> => ingest(undefined as never, { householdId: "h", userId: "u" }, { name, bytes, source: "web" }, undefined, {} as BlobStore);
const reasons = (r: Ingested[]) => r.map((x) => [x.name, x.skipped]);

test("empty, unsupported and office files are refused", async () => {
  expect(reasons(await refused("a.pdf", new Uint8Array()))).toEqual([["a.pdf", "empty"]]);
  expect(reasons(await refused("a.pdf", text("not a pdf")))).toEqual([["a.pdf", "unsupported-type"]]);
  expect(reasons(await refused("a.docx", zipSync({ "[Content_Types].xml": text("<?xml?>") })))).toEqual([["a.docx", "unsupported-type"]]);
  expect(reasons(await refused("a.zip", text("PK\x03\x04 damaged")))).toEqual([["a.zip", "unsupported-type"]]);
});

test("ZIP limits come from the central directory", async () => {
  const many = Object.fromEntries(Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => [`${i}.txt`, text("x")]));
  expect(reasons(await refused("many.zip", zipSync(many)))).toEqual([["many.zip", "zip-limit"]]);
  expect(reasons(await refused("bomb.zip", zipSync({ "zeros.pdf": new Uint8Array(1024 * 1024) }, { level: 9 })))).toEqual([["zeros.pdf", "zip-limit"]]);
  const hidden = zipSync({ "__MACOSX/a.pdf": text("x"), ".DS_Store": text("x"), "d/.hidden": text("x") });
  expect(reasons(await refused("mac.zip", hidden))).toEqual([["mac.zip", "empty"]]);
  expect(reasons(await refused("outer.zip", zipSync({ "inner.zip": zipSync({ a: text("a") }) })))).toEqual([["inner.zip", "unsupported-type"]]);
});

test("a PDF header may follow a BOM or blank lines", () => {
  for (const head of ["\xef\xbb\xbf%PDF-1.7", "\n%PDF-1.7", "\r\n  %PDF-1.4"]) expect(sniff(Uint8Array.from(head, (c) => c.charCodeAt(0)))?.type).toBe("pdf");
  expect(sniff(text("see %PDF-1.7"))).toBeUndefined();
});

test("a DOS end-of-file byte does not make a CSV binary", () => {
  expect(sniff(text("Datum;Betrag\r\n01.01.2025;1.00\r\n\x1a"))?.type).toBe("csv");
});

test("a mapping's own delimiter counts", () => {
  const b = text("Datum|Betrag\n01.01.2025|1.00\n");
  expect(sniff(b)).toBeUndefined();
  expect(sniff(b, ["|"])?.type).toBe("csv");
});

test("vCards, calendars and text files in a ZIP are not CSV exports", async () => {
  const lines = "Hallo, Welt\nzweite, Zeile\n";
  expect(sniff(text("BEGIN:VCARD\nN:MUSTER;ANNA\nORG:A;B\nEND:VCARD\n"))).toBeUndefined();
  expect(sniff(text("BEGIN:VCALENDAR\nRRULE:FREQ=DAILY;COUNT=2\nX:a;b\nEND:VCALENDAR\n"))).toBeUndefined();
  expect(reasons(await refused("export.zip", zipSync({ "README.txt": text(lines), "a.vcf": text(lines), "b.ics": text(lines) })))).toEqual([
    ["README.txt", "unsupported-type"],
    ["a.vcf", "unsupported-type"],
    ["b.ics", "unsupported-type"],
  ]);
});

// No database is touched: an archive over the budget is refused before anything is stored.
const within = (bytes: Uint8Array, budget: ZipBudget) => ingest(undefined as never, { householdId: "h", userId: "u" }, { name: "x.zip", bytes, source: "web" }, budget, {} as BlobStore);

test("a ZIP that expands past the budget of the request is refused and spends nothing", async () => {
  const two = zipSync({ "a.pdf": new Uint8Array(3 * 1024 * 1024), "b.pdf": new Uint8Array(3 * 1024 * 1024) });
  const budget = { bytes: 5 * 1024 * 1024, entries: 10 };
  expect(reasons(await within(two, budget))).toEqual([["x.zip", "zip-limit"]]);
  expect(budget).toEqual({ bytes: 5 * 1024 * 1024, entries: 10 });
});

test("the archives of one request share one budget", async () => {
  const one = zipSync({ "a.txt": text("x") });
  const budget = { bytes: 100, entries: 1 };
  expect(reasons(await within(one, budget))).toEqual([["a.txt", "unsupported-type"]]);
  expect(reasons(await within(one, budget))).toEqual([["x.zip", "zip-limit"]]);
});

test("an archive that lists too many names, ignored ones included, is refused", async () => {
  const hidden = zipSync(Object.fromEntries(Array.from({ length: MAX_ZIP_LISTED + 1 }, (_, i) => [`.${i}`, new Uint8Array()])));
  expect(reasons(await within(hidden, zipBudget()))).toEqual([["x.zip", "zip-limit"]]);
});
