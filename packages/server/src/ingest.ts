/**
 * The one ingest service behind both doors (RFC 0004): `POST /v1/files` (session) and
 * `POST /api/ingest` (device token). Content is sniffed by its bytes, never by name or client
 * type; every file that is stored gets a parse job, so nothing disappears unnoticed.
 */
import { db, decodeXml, jobs, kindFromName, MAX_XML_BYTES, schema, sniffImage, type BlobStore, type Scoped } from "@finance/core";
import { unzipSync, type UnzipFileInfo } from "fflate";
import { MAX_CSV_BYTES } from "./csv-job";
import type { DocTypeHint } from "./route";
import type { Ctx } from "./scope";
import { blobs } from "./store";

export const MAX_FILE = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 1000;
export const MAX_ZIP_TOTAL = 500 * 1024 * 1024;
export const MAX_ZIP_RATIO = 100;

export type Source = "web" | "share" | "zip";
export interface IngestInput {
  name: string;
  bytes: Uint8Array;
  source: Source;
  hint?: DocTypeHint;
}
export type SkipReason = "unsupported-type" | "too-large" | "zip-limit" | "empty";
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
  return /[\x00-\x08\x0e-\x1f]/.test(text) ? undefined : text.replace(/^(﻿|\xEF\xBB\xBF)/, "");
}

/** Decode the head of an XML file as the parser will (BOM, UTF-16, declared encoding) and look for the camt.053 namespace. */
export function isCamt053(bytes: Uint8Array): boolean {
  try {
    return /camt\.053/.test(decodeXml(bytes.subarray(0, 65536), false));
  } catch {
    return false; // an encoding the parser cannot read either
  }
}

/** Delimited text: at least two lines that share a delimiter. */
function isCsv(text: string): boolean {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim());
  return [";", ",", "\t"].some((d) => lines.filter((l) => l.includes(d)).length >= 2);
}

/** What a file is, from its bytes. */
export function sniff(bytes: Uint8Array): Sniffed | undefined {
  if (starts(bytes, "%PDF-")) return { type: "pdf", mime: "application/pdf" };
  if (starts(bytes, "PK\x03\x04") || starts(bytes, "PK\x05\x06")) return { type: "zip", mime: "application/zip" };
  const image = sniffImage(bytes);
  if (image) return { type: "image", mime: image === "heif" ? "image/heic" : `image/${image}` };
  const text = textHead(bytes);
  if (text === undefined) return undefined;
  // Markup is stored only when it says it is XML: an HTML page is not a document we hold.
  if (/^\s*</.test(text)) return /^\s*<\?xml/.test(text) || isCamt053(bytes) ? { type: "xml", mime: "application/xml" } : undefined;
  return isCsv(text) ? { type: "csv", mime: "text/csv" } : undefined;
}

const LIMITS = { pdf: MAX_FILE, image: MAX_FILE, xml: MAX_XML_BYTES, csv: MAX_CSV_BYTES };

/** Store an upload (a ZIP is expanded one level) and queue a parse for each new file. */
export async function ingest(sql: Scoped, who: Ctx, input: IngestInput, store: BlobStore = blobs()): Promise<Ingested[]> {
  const { name, bytes } = input;
  if (!bytes.length) return [{ name, skipped: "empty" }];
  const found = sniff(bytes);
  if (!found) return [{ name, skipped: "unsupported-type" }];
  if (found.type === "zip") {
    // Only the upload itself is expanded; an archive inside an archive is skipped.
    return input.source === "zip" ? [{ name, skipped: "unsupported-type" }] : unzip(sql, who, input, store);
  }
  if (bytes.length > LIMITS[found.type]) return [{ name, skipped: "too-large" }];

  const { sha256 } = await store.put(bytes);
  const kind = found.type === "pdf" ? kindFromName(name) : found.type === "image" ? "receipt" : found.type === "csv" ? "csv" : isCamt053(bytes) ? "camt053" : "xml";
  const [row] = await db(sql)
    .insert(schema.files)
    .values({ householdId: who.householdId, uploadedBy: who.userId, sha256, name, mime: found.mime, size: bytes.length, kind, source: input.source, hint: input.hint })
    .onConflictDoNothing({ target: [schema.files.householdId, schema.files.sha256] })
    .returning({ id: schema.files.id });
  // No id of the existing file: it may be private to another member, and the answer must not differ.
  if (!row) return [{ name, duplicate: true }];
  await jobs.enqueue(sql, "parse", { fileId: row.id }, "cpu", who.householdId);
  return [{ name, id: row.id }];
}

/** Archive limits are checked on the central directory, before anything is inflated. */
async function unzip(sql: Scoped, who: Ctx, input: IngestInput, store: BlobStore): Promise<Ingested[]> {
  const all: UnzipFileInfo[] = [];
  try {
    unzipSync(input.bytes, { filter: (f) => (all.push(f), false) });
  } catch {
    return [{ name: input.name, skipped: "unsupported-type" }];
  }
  // Office documents are ZIPs too: their parts are not documents of their own.
  if (all.some((f) => f.name === "[Content_Types].xml")) return [{ name: input.name, skipped: "unsupported-type" }];
  const wanted = all
    .map((info, index) => ({ info, index, name: info.name.replace(/^.*\//, "") }))
    .filter((e) => e.name && !e.name.startsWith(".") && !e.info.name.split("/").includes("__MACOSX"));
  if (!wanted.length) return [{ name: input.name, skipped: "empty" }];
  const expanded = wanted.reduce((a, e) => a + Math.max(e.info.originalSize, e.info.size), 0);
  if (wanted.length > MAX_ZIP_ENTRIES || expanded > MAX_ZIP_TOTAL) return [{ name: input.name, skipped: "zip-limit" }];

  const out: Ingested[] = [];
  for (const { info, index, name } of wanted) {
    if (info.originalSize > MAX_ZIP_RATIO * Math.max(info.size, 1)) {
      out.push({ name, skipped: "zip-limit" });
      continue;
    }
    if (info.originalSize > MAX_FILE) {
      out.push({ name, skipped: "too-large" });
      continue;
    }
    let bytes: Uint8Array | undefined;
    try {
      // One entry at a time: only it is held in memory, bounded by what the directory declares.
      let i = 0;
      bytes = unzipSync(input.bytes, { filter: () => i++ === index })[info.name];
    } catch {
      bytes = undefined; // encrypted or damaged
    }
    if (!bytes) out.push({ name, skipped: "unsupported-type" });
    else out.push(...(await ingest(sql, who, { name, bytes, source: "zip", hint: input.hint }, store)));
  }
  return out;
}
