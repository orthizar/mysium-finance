import { db, decodeXml, jobs, kindFromName, MAX_XML_BYTES, schema, type Scoped } from "@finance/core";
import { unzipSync } from "fflate";
import { prestoreBlob, putBlob } from "./blob-gc";
import { matchOnUpload } from "./csv-job";
import type { Ctx } from "./scope";

const ACCEPT = /\.(pdf|xml|csv|jpe?g|png|heic|webp)$/i;
const MIME: Record<string, string> = { pdf: "application/pdf", xml: "application/xml", csv: "text/csv", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", webp: "image/webp" };

export interface Ingested {
  name: string;
  id?: string;
  duplicate?: boolean;
  skipped?: string;
}

const isZip = (name: string, bytes: Uint8Array) => /\.zip$/i.test(name) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
const extension = (name: string) => name.split(".").pop()!.toLowerCase();
const unzipped = (bytes: Uint8Array) =>
  Object.entries(unzipSync(bytes, { filter: (f) => ACCEPT.test(f.name) && !f.name.startsWith("__MACOSX") })).map(([n, b]) => [n.replace(/^.*\//, ""), b] as const);

/** Why a file is not taken, judged by its name and bytes alone. */
function refused(name: string, bytes: Uint8Array): string | undefined {
  if (!ACCEPT.test(name)) return "not a PDF, camt.053 XML, CSV, image or ZIP";
  // XML is accepted only as ISO 20022 camt.053 (the namespace sits in the root element).
  if (extension(name) !== "xml") return undefined;
  if (bytes.length > MAX_XML_BYTES) return "XML larger than 20 MB";
  if (!isCamt053(bytes)) return "XML, but not camt.053";
}

/**
 * Before the upload's transaction: put into the store what `ingest` is going to store. CSVs are left
 * out, because whether one is kept depends on the household's mappings, which only the transaction reads.
 * Best effort: a failure is logged, and `putBlob` in the transaction still has to succeed.
 */
export async function prestore(name: string, bytes: Uint8Array): Promise<void> {
  try {
    if (isZip(name, bytes)) {
      for (const [n, b] of unzipped(bytes)) await prestore(n, b);
    } else if (!refused(name, bytes) && extension(name) !== "csv") await prestoreBlob(bytes);
  } catch (e) {
    console.warn(`[upload] could not write to the store ahead of the transaction: ${e instanceof Error ? e.message : e}`);
  }
}

/** Store an upload (a ZIP is expanded) and queue a parse for each new file. */
export async function ingest(sql: Scoped, who: Ctx, name: string, bytes: Uint8Array): Promise<Ingested[]> {
  if (isZip(name, bytes)) {
    const out: Ingested[] = [];
    for (const [n, b] of unzipped(bytes)) out.push(...(await ingest(sql, who, n, b)));
    return out;
  }
  const skipped = refused(name, bytes);
  if (skipped) return [{ name, skipped }];
  const ext = extension(name);
  // A CSV is stored only when one of the household's mappings reconciles it; otherwise it is refused, never guessed.
  if (ext === "csv") {
    const why = await matchOnUpload(sql, who.householdId, bytes);
    if (why) return [{ name, skipped: why }];
  }
  const { sha256: sha } = await putBlob(sql, bytes);
  const [row] = await db(sql)
    .insert(schema.files)
    .values({
      householdId: who.householdId,
      uploadedBy: who.userId,
      sha256: sha,
      name,
      mime: MIME[ext] ?? "application/octet-stream",
      size: bytes.length,
      kind: ext === "pdf" ? kindFromName(name) : ext === "xml" ? "camt053" : ext === "csv" ? "csv" : "receipt",
    })
    .onConflictDoNothing({ target: [schema.files.householdId, schema.files.sha256] })
    .returning({ id: schema.files.id });
  if (!row) return [{ name, duplicate: true }];
  await jobs.enqueue(sql, "parse", { fileId: row.id }, "cpu", who.householdId);
  return [{ name, id: row.id }];
}

/** Decode the head of an XML file as the parser will (BOM, UTF-16, declared encoding) and look for the camt.053 namespace. */
export function isCamt053(bytes: Uint8Array): boolean {
  try {
    return /camt\.053/.test(decodeXml(bytes.subarray(0, 65536), false));
  } catch {
    return false; // an encoding the parser cannot read either
  }
}
