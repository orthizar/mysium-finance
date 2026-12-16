import { expect, test } from "bun:test";
import type { PdfText, Word } from "../pdf";
import { parseLohnausweis } from "./lohnausweis";

/** One line per row: label words at the left, the amount at the right. Synthetic. */
function doc(rows: [string, string?][]): PdfText {
  const words: Word[] = [];
  rows.forEach(([label, amt], i) => {
    const y1 = 50 + i * 14;
    label.split(" ").forEach((t, j) => words.push({ page: 1, text: t, x0: 40 + j * 30, x1: 66 + j * 30, y0: y1 - 8, y1 }));
    if (amt) words.push({ page: 1, text: amt, x0: 450, x1: 500, y0: y1 - 8, y1 });
  });
  return { pages: [{ width: 595, height: 842 }], words };
}

const rows = (net = "70'900.00"): [string, string?][] => [
  ["Lohnausweis MUSTER ANNA"],
  ["Zeitraum 01.01.2025 - 31.12.2025"],
  ["1. Lohn", "80'000.00"],
  ["2.3 Andere", "1'000.00"],
  ["3. Unregelmässige Leistungen", "5'000.00"],
  ["8. Bruttolohn total", "86'000.00"],
  ["9. AHV/IV/EO/ALV", "-4'600.00"],
  ["10.1 BVG ordentlich", "-10'500.00"],
  ["11. Nettolohn", net],
];

test("reconciling certificate is evidence with fields in Rappen", () => {
  const r = parseLohnausweis(doc(rows()));
  expect(r.reconciled).toBe(true);
  expect(r.txns).toEqual([]);
  expect(r.fields).toMatchObject({ gross: 8_600_000, net: 7_090_000, social: 460_000, pension: 1_050_000, periodEnd: "2025-12-31" });
});

test("a wrong net does not reconcile", () => {
  expect(parseLohnausweis(doc(rows("71'900.00"))).reconciled).toBe(false);
});

test("missing totals do not reconcile", () => {
  expect(parseLohnausweis(doc(rows().filter((r) => !r[0].startsWith("11.")))).reconciled).toBe(false);
});
