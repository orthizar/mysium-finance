/**
 * Where the eCH-0196 XML of a PDF comes from (RFC 0008): an attachment, else the Macro PDF417
 * barcode sheets ("Barcode Generierung - Technische Wegleitung": the XML is ZLIB-compressed and
 * split over the symbols of one structured append sequence). Everything here is hostile input, so
 * sizes, symbol and page counts and time are bounded.
 */
import { inflateSync } from "node:zlib";
import type { PdfText } from "../../../pdf";
import { decodeXml, MAX_XML_BYTES } from "../../xml";

/** The XML of a tax statement, or why the one that is there cannot be read. */
export type EchSource = { xml: string; from: "attachment" | "barcode" } | { error: string; from: "attachment" | "barcode" };

/** Barcode sheets are looked for in at most this many pages, counted from the end. */
export const MAX_BARCODE_PAGES = 60;
/** Six symbols per sheet (the standard), so this is MAX_BARCODE_PAGES full sheets. */
export const MAX_SEGMENTS = 360;
/** Pages without a symbol that are passed over at the end of the document before giving up. */
const TRAILING_PAGES = 3;

/** Whether the text is an XML document whose root element is `taxStatement`. Cheap, and no parse. */
export const isTaxStatement = (xml: string) => /<(?:[\w-]+:)?taxStatement[\s/>]/.test(xml.slice(0, 4096));

function xmlOf(bytes: Uint8Array): string | undefined {
  try {
    const xml = decodeXml(bytes);
    return isTaxStatement(xml) ? xml : undefined;
  } catch {
    return undefined;
  }
}

/** The tax statement among a PDF's attachments. */
export function fromAttachments(files: Uint8Array[]): EchSource | undefined {
  const found: string[] = [];
  for (const content of files) {
    if (content.length > MAX_XML_BYTES) {
      if (isTaxStatement(new TextDecoder().decode(content.subarray(0, 4096)))) return { error: "attached XML is too large", from: "attachment" };
      continue;
    }
    const xml = xmlOf(content);
    if (xml) found.push(xml);
  }
  if (!found.length) return undefined;
  if (found.some((x) => x !== found[0])) return { error: "the PDF has several different tax statements attached", from: "attachment" };
  return { xml: found[0]!, from: "attachment" };
}

/** One decoded Macro PDF417 symbol. */
export interface Segment {
  /** 0-based position in the sequence. */
  index: number;
  /** Number of symbols in the sequence, or <= 0 when this symbol does not say. */
  count: number;
  /** The file id shared by the symbols of one sequence. */
  id: string;
  bytes: Uint8Array;
}

/**
 * Join and inflate the symbols of one sequence. Mixed, conflicting or missing symbols are refused;
 * a missing last symbol shows as a ZLIB stream that ends early. Undefined when the content is
 * something else than a tax statement (other eCH documents use the same barcodes).
 */
export function assemble(segments: Segment[]): EchSource | undefined {
  const fail = (error: string): EchSource => ({ error, from: "barcode" });
  if (!segments.length) return undefined;
  if (segments.length > MAX_SEGMENTS) return fail("too many barcode symbols");
  if (new Set(segments.map((s) => s.id)).size > 1) return fail("barcode symbols of several documents are mixed");
  const counts = new Set(segments.map((s) => s.count).filter((n) => n > 0));
  if (counts.size > 1) return fail("barcode symbols disagree on their number");
  const byIndex = new Map<number, Uint8Array>();
  for (const s of segments) {
    const seen = byIndex.get(s.index);
    if (seen && Buffer.compare(seen, s.bytes) !== 0) return fail(`barcode symbol ${s.index + 1} appears twice with different content`);
    byIndex.set(s.index, s.bytes);
  }
  const count = [...counts][0] ?? Math.max(...byIndex.keys()) + 1;
  if (count > MAX_SEGMENTS) return fail("too many barcode symbols");
  const parts: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const part = byIndex.get(i);
    if (!part) return fail(`barcode symbol ${i + 1} of ${count} is missing or unreadable`);
    parts.push(part);
  }
  if (byIndex.size > count) return fail("more barcode symbols than the sequence has");
  let bytes: Uint8Array;
  try {
    bytes = inflateSync(Buffer.concat(parts), { maxOutputLength: MAX_XML_BYTES });
  } catch {
    return fail("barcode content cannot be decompressed (incomplete, damaged or too large)");
  }
  const xml = xmlOf(bytes);
  return xml ? { xml, from: "barcode" } : undefined;
}

let reader: Promise<typeof import("zxing-wasm/reader")> | undefined;

/**
 * zxing-wasm with the WASM file from node_modules. Without this it would download the file from a
 * public CDN at run time, which this application must never do.
 */
function zxing() {
  return (reader ??= (async () => {
    const lib = await import("zxing-wasm/reader");
    const wasm = await Bun.file(Bun.fileURLToPath(import.meta.resolve("zxing-wasm/reader/zxing_reader.wasm"))).arrayBuffer();
    await lib.prepareZXingModule({ overrides: { wasmBinary: wasm }, fireImmediately: true });
    return lib;
  })());
}

/** The Macro PDF417 symbols on one rendered page. */
export async function readSegments(image: Uint8Array): Promise<Segment[]> {
  const { readBarcodes } = await zxing();
  const found = await readBarcodes(image, { formats: ["PDF417"], tryHarder: true });
  return found.filter((r) => r.isValid && r.sequenceIndex >= 0).map((r) => ({ index: r.sequenceIndex, count: r.sequenceSize, id: r.sequenceId, bytes: r.bytes }));
}

const TITLE = /Steuerauszug|Steuerverzeichnis|relev[ée] fiscal|attestation fiscale|estratto fiscale|e-?tax statement|eCH-?0196/i;

/** The words name a tax statement, or there are no words to tell (a scan). */
export const looksLikeTaxStatement = (pdf: PdfText) => !pdf.words.length || TITLE.test(pdf.words.map((w) => w.text).join(" "));

/** Rendering costs time, so only documents that can hold barcode sheets: the standard wants landscape pages at the end. */
export function mayHaveSheets(pdf: PdfText): boolean {
  const last = pdf.pages.at(-1);
  return !!last && (last.width > last.height || looksLikeTaxStatement(pdf));
}

/**
 * Read the barcode sheets, from the last page backwards, until the sequence is complete.
 * `render` turns a 1-based page into an image (300 dpi); it enforces `deadline` itself.
 */
export async function fromBarcodes(pdf: PdfText, render: (page: number) => Promise<Uint8Array>, deadline: number): Promise<EchSource | undefined> {
  const segments: Segment[] = [];
  const have = new Set<number>();
  const total = pdf.pages.length;
  for (let page = total; page > 0 && total - page < MAX_BARCODE_PAGES; page--) {
    if (Date.now() >= deadline) return segments.length ? { error: "time limit reached while reading the barcode sheets", from: "barcode" } : undefined;
    const found = await readSegments(await render(page));
    if (!found.length) {
      if (segments.length || total - page + 1 >= TRAILING_PAGES) break;
      continue;
    }
    segments.push(...found);
    for (const s of found) have.add(s.index);
    const count = segments.find((s) => s.count > 0)?.count;
    if (segments.length > MAX_SEGMENTS || (count && have.size >= count)) break;
  }
  const source = assemble(segments);
  // A broken sequence on a document that is not a tax statement is somebody else's barcode.
  return source && "error" in source && !looksLikeTaxStatement(pdf) ? undefined : source;
}
