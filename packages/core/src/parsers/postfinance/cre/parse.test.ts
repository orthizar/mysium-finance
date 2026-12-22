import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseCre } from ".";

// One synthetic line per entry, tokens 80 pt apart.
function doc(lines: string[][]): PdfText {
  const words: Word[] = [];
  lines.forEach((tokens, i) =>
    tokens.forEach((text, j) => words.push({ page: 1, text, x0: 40 + j * 80, x1: 80 + j * 80, y0: 40 + i * 15, y1: 48 + i * 15 })),
  );
  return { pages: [{ width: 595, height: 842 }], words };
}

const confirmation = (date: string, amount: string) => [
  ["Zahlungsbestätigung"],
  [`Datum: ${date}`],
  ["Empfänger", "Betrag"],
  ["CHF", "Zahlung", amount],
  ["Pizzeria Roma"],
  ["Total", amount],
];

test("a second confirmation in one file does not reconcile: only the first would be read", () => {
  const first = confirmation("14.03.2026", "50.00");
  expect(parseCre(doc(first)).reconciled).toBe(true);
  expect(parseCre(doc([...first, ...confirmation("15.03.2026", "20.00")])).reconciled).toBe(false);
});
