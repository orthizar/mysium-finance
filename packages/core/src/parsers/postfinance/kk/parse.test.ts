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
const txns: [number, string][][] = [
  [[40, "Transaktionen"]],
  [[40, "10.01.26 Muster Shop"], [520, "30.00"]],
  [[40, "11.01.26 Muster Shop"], [515, "-30.00"]],
];
test("kk without a new balance in the summary does not reconcile", () => {
  const paid: [number, string][][] = [[[40, "Ihre Zahlungen"]], [[40, "05.01.26 Zahlung"], [515, "-100.00"]]];
  const r = parseKk(doc([...bill("01.01.26 – 31.01.26", ["100.00", "-100.00", "0.00"]), ...paid]));
  expect(r.reconciled).toBe(false);
});

test("kk holding a second bill does not reconcile", () => {
  const zero = ["0.00", "0.00", "0.00", "0.00"];
  const first = [...bill("01.01.26 – 31.01.26", zero), ...txns];
  expect(parseKk(doc(first)).reconciled).toBe(true);
  expect(parseKk(doc([...first, ...bill("01.02.26 – 28.02.26", zero), ...txns])).reconciled).toBe(false);
});

test("kk whose amount column is in another currency is not read as francs", () => {
  const rows = [...bill("01.01.26 – 31.01.26", ["0.00", "0.00", "0.00", "0.00"]), ...txns];
  const eur = rows.map((row) => row.map(([x, t]): [number, string] => [x, t === "Betrag in CHF" ? "Betrag in EUR" : t]));
  expect(parseKk(doc(eur)).checks.filter((c) => !c.ok).map((c) => c.name)).toContain("no currency but francs named");
});
