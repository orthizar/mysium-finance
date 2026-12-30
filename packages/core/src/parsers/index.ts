import type { PdfText } from "../pdf";
import { parser as camt053 } from "./camt053";
import type { ParsedDoc, ParsedStatement } from "./common";
import { parser as csv, type CsvMapping } from "./csv";
import { enforce } from "./host";
import { byKind, registry } from "./registry";

export * from "./common";
export * from "./contract";
export * from "./csv";
export { EXPORT_DEPOT, isRevolutCryptoCsv, parseRevolutCryptoCsv } from "./revolut/crypto_csv";
export { enforce } from "./host";
export { detect, register, registry } from "./registry";
export { decodeXml, MAX_XML_BYTES } from "./xml";
/** Per parser and derived from its sources, never bumped by hand (see version.ts). */
export { versionOf } from "./version";

/** A parser's `kind`, or "unknown". */
export type DocKind = string;

/** Classify by file name (today: PostFinance's prefixes, and the salary certificate). */
export function kindFromName(name: string): DocKind {
  return registry.find((p) => p.input !== "text" && p.detect({ name, mime: "application/pdf" }))?.kind ?? "unknown";
}

/** The kind to store for a file: only "unknown" is ever reclassified; a known kind is kept. */
export function reclassify(kind: string, name: string): string {
  return kind === "unknown" ? kindFromName(name) : kind;
}

/** The kind that parses this document: a tax statement is known by its content, whatever the file is called. */
export const kindFor = (kind: string, pdf: PdfText): string => (pdf.ech ? "ech0196" : kind);

/** What parses.parser holds for a file of this kind: the parser's id, else the kind itself. */
export const parserId = (kind: string): string => byKind(kind)?.id ?? kind;

/**
 * Run the parser for a stored file's kind, under the host's reconciliation rules. `kind` comes from
 * the database and may name a type that has no parser (photos are stored as 'receipt'); those
 * return undefined and go to review. camt.053 and CSV are not PDFs: see parseCamt053 and parseCsv.
 */
export function parse(kind: string, pdf: PdfText): ParsedDoc | undefined {
  const p = byKind(kind);
  if (!p || p.input === "text") return undefined;
  return enforce(p.parse({ name: "", mime: "application/pdf", pdf }) as ParsedDoc);
}

/** camt.053 under the host rules, each statement on its own. Throws if the XML is not camt.053. */
export const parseCamt053 = (data: string | Uint8Array): ParsedStatement[] => camt053.parse({ name: "", mime: "application/xml", data }).map(enforce);

/** A CSV export read by a mapping, under the host rules. Never throws. */
export const parseCsv = (data: string, mapping: CsvMapping): ParsedStatement => enforce(csv.parse({ name: "", mime: "text/csv", data, mapping }));
