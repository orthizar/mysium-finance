import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseTax } from ".";

const w = (text: string, x0: number, x1: number, y1: number): Word => ({ page: 1, text, x0, x1, y0: y1 - 8, y1 });

const closing = (y: number, year: string, balance: string): Word[] => [
  w("Datum", 40, 65, y),
  w("Gutschrift", 300, 340, y),
  w("Lastschrift", 360, 400, y),
  w("Saldo", 490, 520, y),
  w(`31.12.${year}`, 40, 80, y + 15),
  w("Kontostand", 112, 152, y + 15),
  w(balance, 488, 520, y + 15),
  w("Kontostand nach Zinsabschluss", 112, 228, y + 30),
  w(balance, 488, 520, y + 30),
];

test("a second closing in one file does not reconcile: only the first would be read", () => {
  const pdf = (words: Word[]): PdfText => ({ pages: [{ width: 595, height: 842 }], words });
  const first = closing(80, "2024", "100.00");
  expect(parseTax(pdf(first)).reconciled).toBe(true);
  expect(parseTax(pdf([...first, ...closing(200, "2025", "300.00")])).reconciled).toBe(false);
});
