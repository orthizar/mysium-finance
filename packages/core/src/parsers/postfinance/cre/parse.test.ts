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

test("a second confirmation is found when its header line is merged with other text", () => {
  const second = confirmation("15.03.2026", "20.00").map((l) => (l[0] === "Empfänger" ? ["Seite", ...l] : l));
  expect(parseCre(doc([...confirmation("14.03.2026", "50.00"), ...second])).reconciled).toBe(false);
});

test("price and grand total lines after the Total are not a second list", () => {
  const lines = [...confirmation("14.03.2026", "50.00"), ["Preis", "1.00"], ["Total", "inkl.", "51.00"]];
  expect(parseCre(doc(lines)).reconciled).toBe(true);
});
