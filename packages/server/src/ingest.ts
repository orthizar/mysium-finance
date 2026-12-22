import { db, decodeXml, jobs, kindFromName, MAX_XML_BYTES, schema, type Scoped } from "@finance/core";
import { unzipSync } from "fflate";
import { matchOnUpload } from "./csv-job";
import type { Ctx } from "./scope";
import { blobs } from "./store";

const ACCEPT = /\.(pdf|xml|csv|jpe?g|png|heic|webp)$/i;
const MIME: Record<string, string> = { pdf: "application/pdf", xml: "application/xml", csv: "text/csv", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", webp: "image/webp" };

export interface Ingested {
  name: string;
  id?: string;
  duplicate?: boolean;
  skipped?: string;
}

/** Store an upload (a ZIP is expanded) and queue a parse for each new file. `csvMapping` is the mapping the uploader picked for CSVs, if any. */
export async function ingest(sql: Scoped, who: Ctx, name: string, bytes: Uint8Array, csvMapping?: string): Promise<Ingested[]> {
  if (/\.zip$/i.test(name) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    const entries = unzipSync(bytes, { filter: (f) => ACCEPT.test(f.name) && !f.name.startsWith("__MACOSX") });
    const out: Ingested[] = [];
    for (const [n, b] of Object.entries(entries)) out.push(...(await ingest(sql, who, n.replace(/^.*\//, ""), b, csvMapping)));
    return out;
  }
  if (!ACCEPT.test(name)) return [{ name, skipped: "not a PDF, camt.053 XML, CSV, image or ZIP" }];
  const ext = name.split(".").pop()!.toLowerCase();
  // XML is accepted only as ISO 20022 camt.053 (the namespace sits in the root element).
  if (ext === "xml" && bytes.length > MAX_XML_BYTES) return [{ name, skipped: "XML larger than 20 MB" }];
  if (ext === "xml" && !isCamt053(bytes)) return [{ name, skipped: "XML, but not camt.053" }];
  // A CSV is stored only when one of the household's mappings reconciles it; otherwise it is refused, never guessed.
  if (ext === "csv") {
    const why = await matchOnUpload(sql, who.householdId, bytes, csvMapping);
    if (why) return [{ name, skipped: why }];
  }
  const { sha256: sha } = await blobs().put(bytes);
  const [row] = await db(sql)
    .insert(schema.files)
    .values({
      householdId: who.householdId,
      uploadedBy: who.userId,
      sha256: sha,
      name,
      mime: MIME[ext] ?? "application/octet-stream",
      size: bytes.length,
      csvMapping: ext === "csv" ? csvMapping : undefined,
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
