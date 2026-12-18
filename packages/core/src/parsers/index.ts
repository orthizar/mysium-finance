import type { PdfText } from "../pdf";
import type { ParsedDoc } from "./common";
import { parseCamt053 } from "./camt053";
import { parseCre } from "./cre";
import { parseDep } from "./dep";
import { parseKk } from "./kk";
import { parseLohnausweis } from "./lohnausweis";
import { parseRep } from "./rep";
import { parseKkInterest, parseTax } from "./tax";
import { parserVersion } from "./version";

export * from "./common";
export * from "./csv";
export { parseCamt053 };
export { decodeXml, MAX_XML_BYTES } from "./xml";
/** Derived from the parser sources, never bumped by hand (see version.ts). */
export const PARSER_VERSION = parserVersion();

export type DocKind = "rep" | "kk" | "dep" | "tax" | "kk_interest" | "cre" | "lohnausweis" | "camt053" | "unknown";

/** Classify by PostFinance's filename prefix; content fallback comes with the worker. */
export function kindFromName(name: string): DocKind {
  const n = name.replace(/^.*\//, "");
  if (n.startsWith("REP_")) return "rep";
  if (n.startsWith("KK_Abrechnung")) return "kk";
  if (n.startsWith("KK_Zinsabschluss")) return "kk_interest";
  if (n.startsWith("DEP_")) return "dep";
  if (n.startsWith("TAX_")) return "tax";
  if (n.startsWith("CRE_")) return "cre";
  // Guides and other "Lohn…" files are not certificates.
  if (/lohnausweis/i.test(n) && !/wegleitung|merkblatt|anleitung/i.test(n)) return "lohnausweis";
  return "unknown";
}

/** The kind to store for a file: only "unknown" is ever reclassified; a known kind is kept. */
export function reclassify(kind: string, name: string): string {
  return kind === "unknown" ? kindFromName(name) : kind;
}

export const parsers: Record<Exclude<DocKind, "unknown" | "camt053">, (pdf: PdfText) => ParsedDoc> = {
  rep: parseRep,
  kk: parseKk,
  dep: parseDep,
  tax: parseTax,
  kk_interest: parseKkInterest,
  cre: parseCre,
  lohnausweis: parseLohnausweis,
};

/**
 * Run the parser for a stored file's kind. `kind` comes from the database and may name a type
 * that has no parser (photos are stored as 'receipt'); those return undefined and go to review.
 */
export const parse = (kind: string, pdf: PdfText): ParsedDoc | undefined =>
  Object.hasOwn(parsers, kind) ? parsers[kind as keyof typeof parsers](pdf) : undefined;
