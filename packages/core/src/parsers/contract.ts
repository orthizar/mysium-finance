/**
 * The parser plug-in contract (RFC 0005). A parser is a module in `<institution>/<doc>/` that
 * exports one `parser`. It reads positioned words and reports the document's own checks; whether
 * the result reconciles is decided by the host (host.ts), never by the parser.
 */
import { wordLines, type PdfText } from "../pdf";
import type { ParsedDoc } from "./common";

export interface DocInput {
  name: string;
  mime: string;
  /** Positioned words from extractWords(). */
  pdf?: PdfText;
}

export interface Detection {
  confidence: number; // 0..1
  reason: string;
}

export type ParseResult = ParsedDoc;

export interface Parser {
  /** "<institution>.<doc>"; also the directory: "postfinance.rep" lives in postfinance/rep/. */
  id: string;
  /** Short name stored in files.kind. */
  kind: string;
  institution: string;
  country: "CH";
  docType: "statement" | "card" | "evidence" | "tax" | "insurance" | "salary";
  /** Pure and fast, no I/O. */
  detect(doc: DocInput): Detection | null;
  /** Pure; throws only on malformed input. */
  parse(doc: DocInput): ParseResult;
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
