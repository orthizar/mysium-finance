/** Shared by the Swissquote documents (Yuh accounts are held at Swissquote): right-aligned table cells and page-1 detection. */
import { wordLines, type PdfText, type Word } from "../../pdf";
import { text } from "../common";
import type { Detection, DocInput } from "../contract";

export const lines = (pdf: PdfText, page?: number) => wordLines(page ? pdf.words.filter((w) => w.page === page) : pdf.words);

/** The word of a line whose right edge is that of the column (tables are right-aligned). */
export const cell = (line: Word[], x1: number): string | undefined => line.find((w) => Math.abs(w.x1 - x1) <= 4)?.text;

/** The first Swiss IBAN on any line, printed with or without spaces. */
export function iban(lt: string[]): string | undefined {
  for (const t of lt) {
    const m = /\bCH\d{2}(?: ?[0-9A-Z]){17}(?![0-9A-Z])/.exec(t);
    if (m) return m[0].replace(/ /g, "");
  }
  return undefined;
}

/** Title and issuer on page 1 are enough on their own; the file name alone is not. */
export function detectBy(name: RegExp, title: RegExp) {
  return (doc: DocInput): Detection | null => {
    const lt = doc.pdf ? lines(doc.pdf, 1).map(text) : [];
    if (lt.some((t) => title.test(t)) && lt.some((t) => /Swissquote/.test(t))) return { confidence: 0.9, reason: "title and issuer on page 1" };
    return name.test(doc.name.replace(/^.*\//, "")) ? { confidence: 0.6, reason: "file name" } : null;
  };
}
