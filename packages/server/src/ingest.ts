import { jobs, kindFromName, type Sql } from "@finance/core";
import { unzipSync } from "fflate";
import { put } from "./store";

const ACCEPT = /\.(pdf|xml|jpe?g|png|heic|webp)$/i;
const MIME: Record<string, string> = { pdf: "application/pdf", xml: "application/xml", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", webp: "image/webp" };

export interface Ingested {
  name: string;
  id?: string;
  duplicate?: boolean;
  skipped?: string;
}

/** Store an upload (a ZIP is expanded) and queue a parse for each new file. */
export async function ingest(sql: Sql, owner: string, name: string, bytes: Uint8Array): Promise<Ingested[]> {
  if (/\.zip$/i.test(name) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    const entries = unzipSync(bytes, { filter: (f) => ACCEPT.test(f.name) && !f.name.startsWith("__MACOSX") });
    const out: Ingested[] = [];
    for (const [n, b] of Object.entries(entries)) out.push(...(await ingest(sql, owner, n.replace(/^.*\//, ""), b)));
    return out;
  }
  if (!ACCEPT.test(name)) return [{ name, skipped: "not a PDF, camt.053 XML, image or ZIP" }];
  const ext = name.split(".").pop()!.toLowerCase();
  // XML is accepted only as ISO 20022 camt.053 (the namespace sits in the root element).
  if (ext === "xml" && !isCamt053(bytes)) return [{ name, skipped: "XML, but not camt.053" }];
  const sha = await put(bytes);
  const [row] = await sql`
    insert into files (owner, sha256, name, mime, size, kind)
    values (${owner}, ${sha}, ${name}, ${MIME[ext] ?? "application/octet-stream"}, ${bytes.length}, ${ext === "pdf" ? kindFromName(name) : ext === "xml" ? "camt053" : "receipt"})
    on conflict (owner, sha256) do nothing returning id`;
  if (!row) return [{ name, duplicate: true }];
  await jobs.enqueue(sql, "parse", { fileId: row.id });
  return [{ name, id: row.id as string }];
}

/** Decode the head of an XML file (UTF-8 or BOM-marked/BOM-less UTF-16) and look for the camt.053 namespace. */
export function isCamt053(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 65536);
  let enc = "utf-8";
  if (head[0] === 0xff && head[1] === 0xfe) enc = "utf-16le";
  else if (head[0] === 0xfe && head[1] === 0xff) enc = "utf-16be";
  else if (head[0] === 0x3c && head[1] === 0x00) enc = "utf-16le";
  else if (head[0] === 0x00 && head[1] === 0x3c) enc = "utf-16be";
  return /camt\.053/.test(new TextDecoder(enc).decode(head));
}
