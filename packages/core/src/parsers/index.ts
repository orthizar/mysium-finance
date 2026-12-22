import type { PdfText } from "../pdf";
import { parseCamt053 } from "./camt053";
import type { ParsedDoc } from "./common";
import { enforce } from "./host";
import { byKind, registry } from "./registry";

export * from "./common";
export * from "./contract";
export * from "./csv";
export { enforce } from "./host";
export { detect, register, registry } from "./registry";
export { parseCamt053 };
export { decodeXml, MAX_XML_BYTES } from "./xml";
/** Per parser and derived from its sources, never bumped by hand (see version.ts). */
export { versionOf } from "./version";

/** A parser's `kind`, "camt053" or "unknown". */
export type DocKind = string;

/** Classify by file name (today: PostFinance's prefixes, and the salary certificate). */
export function kindFromName(name: string): DocKind {
  return registry.find((p) => p.detect({ name, mime: "application/pdf" }))?.kind ?? "unknown";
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
 * return undefined and go to review.
 */
export function parse(kind: string, pdf: PdfText): ParsedDoc | undefined {
  const p = byKind(kind);
  return p && enforce(p.parse({ name: "", mime: "application/pdf", pdf }));
}
