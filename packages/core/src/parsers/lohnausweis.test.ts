import { expect, test } from "bun:test";
import type { PdfText, Word } from "../pdf";
import { parseLohnausweis } from "./lohnausweis";
import { kindFromName } from "./index";

/** One line per row: label words at the left, the amount at the right. Synthetic. */
function doc(rows: [string, string?][]): PdfText {
  const words: Word[] = [];
  rows.forEach(([label, amt], i) => {
    const y1 = 50 + i * 14;
    label.split(" ").forEach((t, j) => words.push({ page: 1, text: t, x0: 40 + j * 30, x1: 66 + j * 30, y0: y1 - 8, y1 }));
    if (amt) words.push({ page: 1, text: amt, x0: 510, x1: 560, y0: y1 - 8, y1 });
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

/** Rows as [y, [x, text][]]: free placement, to mimic wrapped labels and scans. */
function placed(rows: [number, [number, string][]][]): PdfText {
  const words: Word[] = [];
  for (const [y1, ws] of rows)
    for (const [x0, t] of ws) words.push({ page: 1, text: t, x0, x1: x0 + 20, y0: y1 - 8, y1 });
  return { pages: [{ width: 595, height: 842 }], words };
}

test("whole-franc, letter-spaced layout with figures on a later line and a misread heading", () => {
  const r = parseLohnausweis(
    placed([
      [70, [[65, "8"], [80, "Rentenbescheinigung"]]], // OCR reads the "B" box as a digit
      [114, [[64, "D"], [79, "2 0 2 5"], [112, "E"], [126, "0 1 . 0 1 2 0 2 5"], [190, "3 1 . 1 2 . 2 0 2 5"]]],
      [302, [[66, "1 ."], [76, "L o h n"]]],
      [320, [[76, "Salario / Rendita"], [540, "5 0 0 0"]]],
      [382, [[66, "3,"], [76, "Unregelmässige Leistungen"]]],
      [390, [[76, "Bonus"], [545, "1 0 0"]]],
      [471, [[67, "8"], [74, "B r u t t o l o h n"], [541, "5 1 0 0"]]],
      [488, [[66, "9. Beiträge AHV"], [477, "-"], [545, "3 0 0"]]],
      [505, [[64, "10"], [77, "Berufliche Vorsorge"], [177, "10.1"], [477, "-"], [548, "2 0"]]],
      [519, [[77, "Previdenza 10.2 Beiträge für den Einkauf"], [478, "-"], [548, "1 0"]]],
      [533, [[64, "1 1 ."], [77, "N e t t o l o h n"], [541, "4 7 7 0"]]],
    ]),
  );
  expect(r.reconciled).toBe(true);
  expect(r.fields).toMatchObject({ gross: 510_000, net: 477_000, pensionBuyIn: 1_000, periodStart: "2025-01-01", periodEnd: "2025-12-31" });
});

test("a figure that does not add up is not loosened", () => {
  const r = parseLohnausweis(
    placed([
      [302, [[66, "1."], [76, "Lohn"], [520, "4'000.00"]]],
      [471, [[67, "8"], [74, "Bruttolohn"], [520, "4'001.00"]]],
      [533, [[64, "11."], [77, "Nettolohn"], [520, "4'001.00"]]],
    ]),
  );
  expect(r.reconciled).toBe(false);
});

test("filename detection matches Lohnausweis anywhere, case-insensitive", () => {
  for (const n of ["Lohnausweis_1.pdf", "2025 lohnausweis Muster.pdf", "x/LOHNAUSWEIS.PDF"]) expect(kindFromName(n)).toBe("lohnausweis");
});

test("a heading subtotal with sub-lines is not double counted", () => {
  const mk = (sub: string) =>
    parseLohnausweis(
      placed([
        [302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]],
        [320, [[66, "2."], [76, "Nebeneinkünfte"], [520, "500.00"]]],
        [334, [[66, "2.1"], [76, "Spesen"], [520, "300.00"]]],
        [348, [[66, "2.2"], [76, "Naturalleistungen"], [520, sub]]],
        [471, [[67, "8"], [74, "Bruttolohn"], [520, "1'500.00"]]],
        [533, [[64, "11."], [77, "Nettolohn"], [520, "1'500.00"]]],
      ]),
    );
  expect(mk("200.00").reconciled).toBe(true);
  expect(mk("250.00").reconciled).toBe(false);
});

test("a bare heading figure without sub-lines still counts once", () => {
  const r = parseLohnausweis(
    placed([
      [302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]],
      [320, [[66, "2."], [76, "Nebeneinkünfte"], [520, "500.00"]]],
      [471, [[67, "8"], [74, "Bruttolohn"], [520, "1'500.00"]]],
      [533, [[64, "11."], [77, "Nettolohn"], [520, "1'500.00"]]],
    ]),
  );
  expect(r.reconciled).toBe(true);
});

test("Ziffer 12 is read without gating", () => {
  const r = parseLohnausweis(
    placed([
      [302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]],
      [471, [[67, "8"], [74, "Bruttolohn"], [520, "1'000.00"]]],
      [533, [[64, "11."], [77, "Nettolohn"], [520, "1'000.00"]]],
      [550, [[64, "12."], [77, "Quellensteuer"], [520, "50.00"]]],
    ]),
  );
  expect(r.reconciled).toBe(true);
  expect(r.fields).toMatchObject({ withholdingTax: 5_000 });
});

test("a certificate spanning pages is read until Ziffer 8 and 11 are found", () => {
  const w = (page: number, y1: number, ws: [number, string][]): Word[] =>
    ws.map(([x0, t]) => ({ page, text: t, x0, x1: x0 + 20, y0: y1 - 8, y1 }));
  const words = [
    ...w(1, 302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]),
    ...w(2, 100, [[67, "8"], [74, "Bruttolohn"], [520, "1'000.00"]]),
    ...w(2, 120, [[64, "11."], [77, "Nettolohn"], [520, "1'000.00"]]),
  ];
  const pages = [{ width: 595, height: 842 }, { width: 595, height: 842 }];
  expect(parseLohnausweis({ pages, words }).reconciled).toBe(true);
  expect(parseLohnausweis({ pages, words: words.filter((x) => x.page === 1) }).reconciled).toBe(false);
});
