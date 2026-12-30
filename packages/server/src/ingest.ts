/**
 * The one ingest service behind both doors (RFC 0004): `POST /v1/files` (session) and
 * `POST /api/ingest` (device token). Content is sniffed by its bytes, never by name or client
 * type; every file that is stored gets a parse job, so nothing disappears unnoticed.
 */
import { db, decodeXml, isRevolutCryptoCsv, jobs, kindFromName, MAX_XML_BYTES, orm, schema, sniffImage, type BlobStore, type Scoped } from "@finance/core";
import { prestoreBlob, putBlob } from "./blob-gc";
import { loadMappings, MAX_CSV_BYTES } from "./csv-job";
import type { DocTypeHint } from "./route";
import { visible, type Ctx } from "./scope";
const { and, eq, inArray } = orm;
import { blobs } from "./store";
import { LongerThanDeclared, unzip, type Entry as ZipEntry } from "./unzip";

export const MAX_FILE = 50 * 1024 * 1024;
/** What one request may unpack to, all its archives together. */
export const MAX_ZIP_ENTRIES = 1000;
export const MAX_ZIP_TOTAL = 500 * 1024 * 1024;
export const MAX_ZIP_RATIO = 100;
/** Names an archive may list, the ignored ones included: each entry that is read walks the list again. */
export const MAX_ZIP_LISTED = 10 * MAX_ZIP_ENTRIES;

export type Source = "web" | "share" | "zip";
export interface IngestInput {
  name: string;
  bytes: Uint8Array;
  source: Source;
  hint?: DocTypeHint;
  /** The CSV mapping the uploader picked, if any. */
  csvMapping?: string;
}
export type SkipReason = "unsupported-type" | "too-large" | "zip-limit" | "empty";
/** What a request may still unpack. One per request, spent by every archive in it. */
export const zipBudget = () => ({ bytes: MAX_ZIP_TOTAL, entries: MAX_ZIP_ENTRIES });
export type ZipBudget = ReturnType<typeof zipBudget>;
export interface Ingested {
  name: string;
  id?: string;
  duplicate?: boolean;
  skipped?: SkipReason;
}

export interface Sniffed {
  type: "pdf" | "image" | "xml" | "csv" | "zip";
  mime: string;
}

const starts = (b: Uint8Array, s: string) => b.length >= s.length && [...s].every((c, i) => b[i] === c.charCodeAt(0));

/** The head of a file as text, whatever its encoding; undefined when it is binary. */
function textHead(bytes: Uint8Array): string | undefined {
  const head = bytes.subarray(0, 65536);
  const utf16 = head[0] === 0xff && head[1] === 0xfe ? "utf-16le" : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : undefined;
  // latin1 maps every byte to a character, so Windows-1252 exports pass; control characters mean binary.
  const text = new TextDecoder(utf16 ?? "latin1").decode(head);
  // DOS tools end a text file with 0x1A.
  const body = text.replace(/\x1a+\s*$/, "");
  return /[\x00-\x08\x0e-\x1f]/.test(body) ? undefined : body.replace(/^(\uFEFF|\xEF\xBB\xBF)/, "");
}

/** Decode the head of an XML file as the parser will (BOM, UTF-16, declared encoding) and look for the camt.053 namespace. */
export function isCamt053(bytes: Uint8Array): boolean {
  try {
    return /camt\.053/.test(decodeXml(bytes.subarray(0, 65536), false));
  } catch {
    return false; // an encoding the parser cannot read either
  }
}

const textLines = (text: string) => text.split(/\r\n|\n|\r/).filter((l) => l.trim());

/** Delimited text: at least two lines that share a delimiter. Contacts and calendars are delimited too, but no export. */
function isCsv(text: string, delimiters: string[]): boolean {
  if (/^\s*BEGIN:V(CARD|CALENDAR)/i.test(text)) return false;
  const lines = textLines(text);
  return [";", ",", "\t", ...delimiters].some((d) => lines.filter((l) => l.includes(d)).length >= 2);
}

/** The PDF header, which some tools put behind a byte order mark or blank lines. */
const isPdf = (bytes: Uint8Array) => /^(\xEF\xBB\xBF)?[\t\n\f\r ]*%PDF-/.test(String.fromCharCode(...bytes.subarray(0, 1024)));

/** What a file is, from its bytes. `delimiters`: those of the household's CSV mappings, beyond the usual ones. */
export function sniff(bytes: Uint8Array, delimiters: string[] = []): Sniffed | undefined {
  if (isPdf(bytes)) return { type: "pdf", mime: "application/pdf" };
  if (starts(bytes, "PK\x03\x04") || starts(bytes, "PK\x05\x06")) return { type: "zip", mime: "application/zip" };
  const image = sniffImage(bytes);
  if (image) return { type: "image", mime: image === "heif" ? "image/heic" : `image/${image}` };
  const text = textHead(bytes);
  if (text === undefined) return undefined;
  // Markup is stored only when it says it is XML: an HTML page is not a document we hold.
  if (/^\s*</.test(text)) return /^\s*<\?xml/.test(text) || isCamt053(bytes) ? { type: "xml", mime: "application/xml" } : undefined;
  return isCsv(text, delimiters) ? { type: "csv", mime: "text/csv" } : undefined;
}

const LIMITS = { pdf: MAX_FILE, image: MAX_FILE, xml: MAX_XML_BYTES, csv: MAX_CSV_BYTES };

/** Store an upload (a ZIP is expanded one level) and queue a parse for each new file. */
export async function ingest(sql: Scoped, who: Ctx, input: IngestInput, budget: ZipBudget = zipBudget(), store: BlobStore = blobs()): Promise<Ingested[]> {
  const { name, bytes } = input;
  if (!bytes.length) return [{ name, skipped: "empty" }];
  let found = sniff(bytes);
  // A saved mapping may use a delimiter of its own; only text of several lines is worth the look-up.
  if (!found && (input.source !== "zip" || /\.csv$/i.test(name)) && textLines(textHead(bytes) ?? "").length > 1) {
    const own = (await loadMappings(sql, who.householdId)).flatMap((m) => m.delimiter ?? []);
    if (own.length) found = sniff(bytes, own);
  }
  // Inside an archive the name may veto: an export is called .csv, a README with commas is not one.
  if (!found || (input.source === "zip" && found.type === "csv" && !/\.csv$/i.test(name))) return [{ name, skipped: "unsupported-type" }];
  if (found.type === "zip") {
    // Only the upload itself is expanded; an archive inside an archive is skipped.
    return input.source === "zip" ? [{ name, skipped: "unsupported-type" }] : expand(sql, who, input, budget, store);
  }
  if (bytes.length > LIMITS[found.type]) return [{ name, skipped: "too-large" }];

  const { sha256 } = await putBlob(sql, bytes, store);
  const kind = found.type === "pdf" ? kindFromName(name) : found.type === "image" ? "receipt" : found.type === "csv" ? (isRevolutCryptoCsv(bytes) ? "revolut_crypto_csv" : "csv") : isCamt053(bytes) ? "camt053" : "xml";
  // What a PDF or photo holds is not known yet, and it may be a health statement: hidden until read.
  const held = found.type === "pdf" || found.type === "image" ? { privateTo: who.userId, sharing: "pending" } : {};
  const [row] = await db(sql)
    .insert(schema.files)
    .values({ householdId: who.householdId, uploadedBy: who.userId, sha256, name, mime: found.mime, size: bytes.length, kind, source: input.source, hint: input.hint, csvMapping: kind === "csv" ? input.csvMapping : undefined, ...held })
    .onConflictDoNothing({ target: [schema.files.householdId, schema.files.sha256] })
    .returning({ id: schema.files.id });
  // No id of the existing file: it may be private to another member, and the answer must not differ.
  if (!row) {
    // Every CSV is stored, so a mapping picked afterwards arrives as a second upload: take it while
    // nothing is booked from a document the caller can see.
    const [again] = kind === "csv" && input.csvMapping
      ? await db(sql)
          .update(schema.files)
          .set({ csvMapping: input.csvMapping })
          .where(and(visible(schema.files, who), eq(schema.files.sha256, sha256), inArray(schema.files.state, ["queued", "review", "held"])))
          .returning({ id: schema.files.id })
      : [];
    if (!again) return [{ name, duplicate: true }];
    await jobs.enqueue(sql, "parse", { fileId: again.id }, "cpu", who.householdId);
    return [{ name, id: again.id }];
  }
  await jobs.enqueue(sql, "parse", { fileId: row.id }, "cpu", who.householdId);
  return [{ name, id: row.id }];
}

type Entry = { name: string; bytes: Uint8Array } | { name: string; skipped: SkipReason };

class TooManyListed extends Error {}

/**
 * The documents of an archive, one at a time. Archive limits are checked on the central directory,
 * before anything is inflated, and unzip.ts stops an entry that is longer than it declares.
 */
function* entries(archive: string, zip: Uint8Array, budget: ZipBudget): Generator<Entry> {
  const all: ZipEntry[] = [];
  try {
    unzip(zip, (f) => {
      if (all.push(f) > MAX_ZIP_LISTED) throw new TooManyListed();
      return false;
    });
  } catch (e) {
    return yield { name: archive, skipped: e instanceof TooManyListed ? "zip-limit" : "unsupported-type" };
  }
  // Office documents are ZIPs too: their parts are not documents of their own.
  if (all.some((f) => f.name === "[Content_Types].xml")) return yield { name: archive, skipped: "unsupported-type" };
  const wanted = all
    .map((info, index) => ({ info, index, name: info.name.replace(/^.*\//, "") }))
    .filter((e) => e.name && !e.name.startsWith(".") && !e.info.name.split("/").includes("__MACOSX"));
  if (!wanted.length) return yield { name: archive, skipped: "empty" };
  // Both sizes: reading takes in at most `size` and gives out at most `originalSize`.
  const cost = wanted.reduce((a, e) => a + Math.max(e.info.originalSize, e.info.size), 0);
  // Spend only what fits, so one refused archive does not use up the budget of the next.
  if (wanted.length > budget.entries || cost > budget.bytes) return yield { name: archive, skipped: "zip-limit" };
  budget.entries -= wanted.length;
  budget.bytes -= cost;

  for (const { info, index, name } of wanted) {
    if (info.originalSize > MAX_ZIP_RATIO * Math.max(info.size, 1)) {
      yield { name, skipped: "zip-limit" };
      continue;
    }
    if (info.originalSize > MAX_FILE) {
      yield { name, skipped: "too-large" };
      continue;
    }
    let bytes: Uint8Array | undefined;
    try {
      // One entry at a time: only it is held in memory, bounded by what the directory declares.
      let i = 0;
      bytes = unzip(zip, () => i++ === index)[info.name];
    } catch (e) {
      if (e instanceof LongerThanDeclared) {
        yield { name, skipped: "zip-limit" };
        continue;
      }
      bytes = undefined; // encrypted or damaged
    }
    yield bytes ? { name, bytes } : { name, skipped: "unsupported-type" };
  }
}

/** Store every document of an archive. */
async function expand(sql: Scoped, who: Ctx, input: IngestInput, budget: ZipBudget, store: BlobStore): Promise<Ingested[]> {
  const out: Ingested[] = [];
  for (const e of entries(input.name, input.bytes, budget)) {
    if ("skipped" in e) out.push(e);
    else out.push(...(await ingest(sql, who, { name: e.name, bytes: e.bytes, source: "zip", hint: input.hint, csvMapping: input.csvMapping }, budget, store)));
  }
  return out;
}

/**
 * Before the upload's transaction: put into the store what `ingest` is going to store (a CSV that only
 * a mapping's own delimiter identifies is left to `putBlob`, since mappings are read in the transaction).
 * It unpacks, so it takes a budget equal to the one `ingest` will get, and spends it the same way.
 * Best effort: a failure is logged, and `putBlob` in the transaction still has to succeed.
 */
export async function prestore(name: string, bytes: Uint8Array, budget: ZipBudget = zipBudget(), inZip = false): Promise<void> {
  try {
    const found = bytes.length ? sniff(bytes) : undefined;
    if (!found || (inZip && found.type === "csv" && !/\.csv$/i.test(name))) return;
    if (found.type !== "zip") {
      if (bytes.length <= LIMITS[found.type]) await prestoreBlob(bytes);
    } else if (!inZip) {
      for (const e of entries(name, bytes, budget)) if ("bytes" in e) await prestore(e.name, e.bytes, budget, true);
    }
  } catch (e) {
    console.warn(`[upload] could not write to the store ahead of the transaction: ${e instanceof Error ? e.message : e}`);
  }
}
