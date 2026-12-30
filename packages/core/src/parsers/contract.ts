/**
 * The parser plug-in contract (RFC 0005). A parser is a module that exports one `parser`: PDF
 * parsers in `<institution>/<doc>/`, camt.053 and CSV in `camt053.ts` and `csv.ts`. It reads a document and reports the document's own checks; whether
 * the result reconciles is decided by the host (host.ts), never by the parser.
 */
import { wordLines, type PdfText } from "../pdf";
import type { ParsedDoc, ParsedStatement } from "./common";
import type { CsvMapping } from "./csv";

export interface DocInput {
  name: string;
  mime: string;
  /** Positioned words from extractWords(). */
  pdf?: PdfText;
  /** The content of a text document (camt.053 XML, CSV): raw bytes, or text already decoded. */
  data?: string | Uint8Array;
  /** The uploader says the export holds everything since the account was opened. */
  allTime?: boolean;
  /** How to read a CSV export. */
  mapping?: CsvMapping;
}

export interface Detection {
  confidence: number; // 0..1
  reason: string;
}

/** A document that may hold several statements (camt.053) returns them all; the host gates each. */
export type ParseResult = ParsedDoc | ParsedStatement[];

export interface Parser<R extends ParseResult = ParseResult> {
  /**
   * "<institution>.<doc>"; also the directory: "postfinance.rep" lives in postfinance/rep/.
   * "camt053" and "csv" have no institution; their directories hold only README and fixtures.
   */
  id: string;
  /** Short name stored in files.kind. */
  kind: string;
  /** What parse() reads: positioned PDF words (`pdf`, the default) or a text document (`data`). */
  input?: "text";
  institution: string;
  country: "CH";
  docType: "statement" | "card" | "evidence" | "tax" | "insurance" | "salary";
  /** Pure and fast, no I/O. */
  detect(doc: DocInput): Detection | null;
  /** Pure; throws only on malformed input. */
  parse(doc: DocInput): R;
}

/**
 * The usual `detect`: the issuer's file name rule, plus a title read from page 1.
 * Name and title 0.9, name only 0.6, title only 0.4.
 */
export function detector(byName: (name: string) => boolean, byTitle: (page1: string[]) => boolean) {
  return ({ name, pdf }: DocInput): Detection | null => {
    const named = byName(name.replace(/^.*\//, ""));
    const titled = !!pdf && byTitle(wordLines(pdf.words.filter((w) => w.page === 1)).map((l) => l.map((w) => w.text).join(" ")));
    if (named && titled) return { confidence: 0.9, reason: "file name and title on page 1" };
    if (named) return { confidence: 0.6, reason: "file name" };
    return titled ? { confidence: 0.4, reason: "title on page 1" } : null;
  };
}
