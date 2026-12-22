import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseKk } from ".";

/** Rows of [x, text]; synthetic card bill lines. */
function doc(rows: [number, string][][]): PdfText {
  const words: Word[] = [];
  rows.forEach((row, i) => {
    for (const [x0, text] of row) words.push({ page: 1, text, x0, x1: x0 + 24, y0: 40 + i * 15, y1: 48 + i * 15 });
  });
  return { pages: [{ width: 595, height: 842 }], words };
}

const bill = (period: string, summary: string[]): [number, string][][] => [
  [[40, `Rechnungsperiode ${period}`]],
  [[40, "Saldo letzte Rechnung / Total / Saldo neue Rechnung"]],
  summary.map((s, i): [number, string] => [40 + i * 80, s]),
  [[480, "Betrag in CHF"]],
];
test("kk without a new balance in the summary does not reconcile", () => {
  const paid: [number, string][][] = [[[40, "Ihre Zahlungen"]], [[40, "05.01.26 Zahlung"], [515, "-100.00"]]];
  const r = parseKk(doc([...bill("01.01.26 – 31.01.26", ["100.00", "-100.00", "0.00"]), ...paid]));
  expect(r.reconciled).toBe(false);
});
