import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseLohnausweis } from ".";
import { kindFromName, reclassify } from "../../index";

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

const P: [number, [number, string][]] = [30, [[40, "Zeitraum"], [100, "01.01.2025"], [160, "bis"], [200, "31.12.2025"]]];
const L1: [number, [number, string][]] = [302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]];
const G: [number, [number, string][]] = [471, [[67, "8"], [74, "Bruttolohn"], [520, "1'000.00"]]];
const N: [number, [number, string][]] = [533, [[64, "11."], [77, "Nettolohn"], [520, "1'000.00"]]];
const mark = (r: ReturnType<typeof parseLohnausweis>) => r.checks.filter((c) => !c.ok).map((c) => c.name);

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

test("filename detection rejects guides and other Lohn files", () => {
  for (const n of ["Lohn_Dezember_2025.pdf", "LOHN_2025.pdf", "Wegleitung_Lohnausweis.pdf"]) expect(kindFromName(n)).toBe("unknown");
});

test("filename detection matches Lohnausweis anywhere, case-insensitive", () => {
  for (const n of ["Lohnausweis_1.pdf", "2025 lohnausweis Muster.pdf", "x/LOHNAUSWEIS.PDF"]) expect(kindFromName(n)).toBe("lohnausweis");
});

test("a heading subtotal with sub-lines is not double counted", () => {
  const mk = (sub: string) =>
    parseLohnausweis(
      placed([
        P,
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
        P,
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
        P,
      [302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]],
      [471, [[67, "8"], [74, "Bruttolohn"], [520, "1'000.00"]]],
      [533, [[64, "11."], [77, "Nettolohn"], [520, "1'000.00"]]],
      [550, [[64, "12."], [77, "Quellensteuer"], [520, "50.00"]]],
    ]),
  );
  expect(r.reconciled).toBe(true);
  expect(r.fields).toMatchObject({ withholdingTax: 5_000 });
});

test("Ziffer 12 without a readable amount states no withholding tax, not zero", () => {
  const r = parseLohnausweis(placed([P, L1, G, N, [550, [[64, "12."], [77, "Quellensteuer"], [520, "5O.OO"]]]]));
  expect(r.reconciled).toBe(true);
  expect(r.fields).not.toHaveProperty("withholdingTax");
});

test("a certificate spanning pages is read until Ziffer 8 and 11 are found", () => {
  const w = (page: number, y1: number, ws: [number, string][]): Word[] =>
    ws.map(([x0, t]) => ({ page, text: t, x0, x1: x0 + 20, y0: y1 - 8, y1 }));
  const words = [
    ...w(1, 30, [[40, "Zeitraum"], [100, "01.01.2025"], [160, "bis"], [200, "31.12.2025"]]),
    ...w(1, 302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]),
    ...w(2, 100, [[67, "8"], [74, "Bruttolohn"], [520, "1'000.00"]]),
    ...w(2, 120, [[64, "11."], [77, "Nettolohn"], [520, "1'000.00"]]),
  ];
  const pages = [{ width: 595, height: 842 }, { width: 595, height: 842 }];
  expect(parseLohnausweis({ pages, words }).reconciled).toBe(true);
  expect(parseLohnausweis({ pages, words: words.filter((x) => x.page === 1) }).reconciled).toBe(false);
});

test("period is gated: no date row is not reconciled", () => {
  const r = parseLohnausweis(placed([L1, G, N]));
  expect(r.reconciled).toBe(false);
  expect(mark(r)).toContain("period found");
  expect(parseLohnausweis(placed([P, L1, G, N])).reconciled).toBe(true);
});

test("period must run forwards within one year", () => {
  const p = (a: string, b: string): [number, [number, string][]] => [30, [[40, "Zeitraum"], [100, a], [160, "bis"], [200, b]]];
  expect(parseLohnausweis(placed([p("31.12.2025", "01.01.2025"), L1, G, N])).reconciled).toBe(false);
  expect(parseLohnausweis(placed([p("01.07.2025", "30.06.2026"), L1, G, N])).reconciled).toBe(false);
});

test("fallback date pattern 'bis' is read", () => {
  const r = parseLohnausweis(placed([P, L1, G, N]));
  expect(r.fields).toMatchObject({ periodStart: "2025-01-01", periodEnd: "2025-12-31" });
});

test("a negative component fails; deductions keep either sign", () => {
  const r = parseLohnausweis(
    placed([P, [302, [[66, "1."], [76, "Lohn"], [520, "1'200.00"]]], [320, [[66, "3."], [76, "Abzug"], [520, "-200.00"]]], G, N]),
  );
  expect(r.reconciled).toBe(false);
  expect(mark(r)).toContain("no negative components");
  const d = (a: string) =>
    parseLohnausweis(placed([P, L1, G, [490, [[66, "9."], [76, "AHV"], [520, a]]], [533, [[64, "11."], [77, "Nettolohn"], [520, "900.00"]]]]));
  expect(d("100.00").reconciled).toBe(true);
  expect(d("-100.00").reconciled).toBe(true);
});

test("two certificates with different values on later pages are not reconciled", () => {
  const w = (page: number, y1: number, ws: [number, string][]): Word[] =>
    ws.map(([x0, t]) => ({ page, text: t, x0, x1: x0 + 20, y0: y1 - 8, y1 }));
  const cert = (page: number, amt: string) => [
    ...w(page, 302, [[66, "1."], [76, "Lohn"], [520, amt]]),
    ...w(page, 471, [[67, "8"], [74, "Bruttolohn"], [520, amt]]),
    ...w(page, 533, [[64, "11."], [77, "Nettolohn"], [520, amt]]),
  ];
  const date = w(1, 30, [[40, "Zeitraum"], [100, "01.01.2025"], [160, "bis"], [200, "31.12.2025"]]);
  const pages = [{ width: 595, height: 842 }, { width: 595, height: 842 }];
  const diff = parseLohnausweis({ pages, words: [...date, ...cert(1, "1'000.00"), ...cert(2, "2'000.00")] });
  expect(diff.reconciled).toBe(false);
  expect(diff.fields).toMatchObject({ gross: 100_000 });
  expect(parseLohnausweis({ pages, words: [...date, ...cert(1, "1'000.00"), ...cert(2, "1'000.00")] }).reconciled).toBe(true);
});

test("two figures under a single-figure Ziffer are ambiguous", () => {
  const r = parseLohnausweis(placed([P, L1, G, [480, [[76, "Bruttolohn"], [520, "1'000.00"]]], N]));
  expect(r.reconciled).toBe(false);
});

test("Ziffer 10 heading subtotal must equal 10.1 + 10.2", () => {
  const mk = (h: string) =>
    parseLohnausweis(
      placed([
        P,
        L1,
        G,
        [490, [[64, "10."], [76, "Berufliche Vorsorge"], [520, h]]],
        [504, [[64, "10.1"], [76, "ordentlich"], [520, "60.00"]]],
        [518, [[64, "10.2"], [76, "Einkauf"], [520, "40.00"]]],
        [533, [[64, "11."], [77, "Nettolohn"], [520, "900.00"]]],
      ]),
    );
  expect(mk("100.00").reconciled).toBe(true);
  const bad = mk("90.00");
  expect(bad.reconciled).toBe(false);
  expect(mark(bad)).toContain("Ziffer 10 subtotal = its lines");
});

test("Ziffer 13 and beyond are ignored", () => {
  const r = parseLohnausweis(placed([P, L1, G, N, [550, [[64, "13."], [77, "Spesen"], [520, "999.00"]]]]));
  expect(r.reconciled).toBe(true);
  expect(r.fields).toMatchObject({ gross: 100_000, net: 100_000 });
  expect(r.fields).not.toHaveProperty("withholdingTax");
});

test("a stray line starting with 2 before Ziffer 1 fails the gate instead of shifting fields", () => {
  const stray: [number, [number, string][]] = [60, [[40, "2"], [60, "Hauptstrasse"]]];
  const r = parseLohnausweis(placed([P, stray, L1, G, N]));
  expect(r.reconciled).toBe(false);
  expect(mark(r)).toContain("Ziffer headings in order");
  expect(parseLohnausweis(placed([P, L1, G, N])).reconciled).toBe(true);
});

/** Ziffern 1 and 2.3, then `between`, then 4, 8 and 11; the totals agree whatever `between` adds to. */
const lost = (between: [number, [number, string][]][]) =>
  parseLohnausweis(
    placed([
      P,
      [302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]],
      [320, [[66, "2."], [76, "Gehaltsnebenleistungen"]]],
      [365, [[66, "2.3"], [90, "Andere"]]],
      ...between,
      [398, [[66, "4."], [76, "Kapitalleistungen"]]],
      [471, [[67, "8"], [74, "Bruttolohn"], [520, "1'500.00"]]],
      [533, [[64, "11."], [77, "Nettolohn"], [520, "1'500.00"]]],
    ]),
  );

test("a figure on a row whose Ziffer was not read is not counted under the Ziffer before", () => {
  for (const row of [
    // the Ziffer "3." dropped, or read as a symbol
    [382, [[76, "Unregelmässige"], [150, "Leistungen"], [520, "500.00"]]],
    [382, [[59, "®"], [76, "Unregelmaessige"], [520, "500.00"]]],
    // the label unreadable too, a row further down with Ziffer 3 missing from the sequence
    [382, [[76, "Unr3ge1"], [520, "500.00"]]],
    // the label of another Ziffer counts even right under the heading above
    [373, [[76, "Unregelmässige"], [520, "500.00"]]],
  ] as [number, [number, string][]][]) {
    const r = lost([row]);
    expect(r.reconciled).toBe(false);
    expect(mark(r)).toContain("figures only on recognised Ziffer rows");
    expect(r.fields).toMatchObject({ benefits: 0 });
  }
});

test("a figure on a second line of a recognised row still counts", () => {
  // right under its row
  expect(lost([[374, [[90, "Naherholung"], [520, "500.00"]]]]).fields).toMatchObject({ benefits: 50_000 });
  expect(mark(lost([[374, [[90, "Naherholung"], [520, "500.00"]]]]))).toEqual([]);
  // further down, but no Ziffer is missing before the next one
  const r = parseLohnausweis(placed([P, L1, [382, [[66, "3."], [76, "Unregelmässige"]]], [397, [[76, "Bonus"]]], [402, [[76, "Gratifikation"], [520, "0.00"]]], [410, [[66, "4."], [76, "Kapitalleistungen"]]], G, N]));
  expect(mark(r)).toEqual([]);
});

test("a numbered footer after Ziffer 15 is not a heading going backwards", () => {
  const r = parseLohnausweis(
    placed([
      P, L1, G, N,
      [576, [[65, "13."], [78, "Spesenvergütungen"]]],
      [691, [[65, "14."], [80, "Gehaltsnebenleistungen"]]],
      [722, [[65, "15."], [83, "Bemerkungen"]]],
      [760, [[67, "1"], [76, "Ort"], [92, "und"], [110, "Datum"]]],
    ]),
  );
  expect(mark(r)).toEqual([]);
  expect(r.reconciled).toBe(true);
});

test("a stray 13 before Ziffer 12 does not silently drop the withholding tax", () => {
  const r = parseLohnausweis(
    placed([
      P, L1, G, N,
      [545, [[65, "13."], [78, "Monatslohn"], [140, "inbegriffen"]]],
      [560, [[64, "12."], [77, "Quellensteuerabzug"], [520, "150.00"]]],
    ]),
  );
  expect(r.reconciled).toBe(false);
  expect(mark(r)).toContain("Ziffer headings in order");
});

test("scan noise in the margin left of the form is not a heading", () => {
  const r = parseLohnausweis(
    placed([P, L1, [396, [[49, "4."], [60, "Kapitalleistungen"]]], [425, [[18, "3"], [26, "(x"]]], G, N]),
  );
  expect(mark(r)).toEqual([]);
  expect(r.reconciled).toBe(true);
});

test("reclassify changes only unknown files", () => {
  expect(reclassify("unknown", "2025_Lohnausweis.pdf")).toBe("lohnausweis");
  expect(reclassify("unknown", "foo.pdf")).toBe("unknown");
  expect(reclassify("rep", "Lohnausweis.pdf")).toBe("rep");
  expect(reclassify("unknown", "REP_1.pdf")).toBe("rep");
  expect(reclassify("tax", "TAX_1.pdf")).toBe("tax");
});

test("a missing Ziffer 8 does not reconcile", () => {
  const r = parseLohnausweis(placed([P, L1, N]));
  expect(r.reconciled).toBe(false);
  expect(mark(r)).toContain("gross and net found");
});

test("common real-world file names are detected, other kinds are not", () => {
  for (const n of ["2025_Lohnausweis.pdf", "Lohnausweis_2025.pdf", "Lohnausweis-2025.pdf", "LOHNAUSWEIS 2025.PDF", "lohnausweis.pdf", "docs/2025_lohnausweis_muster.pdf"])
    expect(kindFromName(n)).toBe("lohnausweis");
  const others = [["REP_2025.pdf", "rep"], ["KK_Abrechnung_1.pdf", "kk"], ["DEP_1.pdf", "dep"], ["TAX_1.pdf", "tax"], ["CRE_1.pdf", "cre"], ["Lohnabrechnung_2025.pdf", "unknown"], ["Lohn.pdf", "unknown"]] as const;
  for (const [n, k] of others) expect(kindFromName(n)).toBe(k);
});

test("Ziffer numbering with and without dots, apostrophes, signs and a zero line", () => {
  const lines = (z: [string, string, string][]): PdfText =>
    placed([P, ...z.map(([num, label, amt], i): [number, [number, string][]] => [100 + i * 14, [[66, num], [80, label], [520, amt]]])]);
  const dotted = lines([["1.", "Lohn", "12'345.60"], ["3.", "Bonus", "0.00"], ["8.", "Bruttolohn", "12'345.60"], ["9.", "AHV", "-1'234.50"], ["11.", "Nettolohn", "11'111.10"]]);
  const bare = lines([["1", "Lohn", "12'345.60"], ["3", "Bonus", "0.00"], ["8", "Bruttolohn", "12'345.60"], ["9", "AHV", "1'234.50"], ["11", "Nettolohn", "11'111.10"]]);
  for (const d of [dotted, bare]) {
    const r = parseLohnausweis(d);
    expect(mark(r)).toEqual([]);
    expect(r.reconciled).toBe(true);
    expect(r.fields).toMatchObject({ salary: 1_234_560, irregular: 0, social: 123_450, net: 1_111_110, pension: 0 });
  }
});

test("a certificate that does not reconcile is evidence for review and creates no bookings", () => {
  const bad = parseLohnausweis(placed([P, L1, [471, [[67, "8"], [74, "Bruttolohn"], [520, "999.00"]]], N]));
  expect(bad.reconciled).toBe(false);
  expect(bad.kind).toBe("evidence");
  expect(bad.txns).toEqual([]);
  const good = parseLohnausweis(placed([P, L1, G, N]));
  expect(good.reconciled).toBe(true);
  expect(good.txns).toEqual([]);
});

const onPage = (page: number, y1: number, ws: [number, string][]): Word[] =>
  ws.map(([x0, t]) => ({ page, text: t, x0, x1: x0 + 20, y0: y1 - 8, y1 }));
const yearCert = (page: number, year: string): Word[] => [
  ...onPage(page, 30, [[40, "Zeitraum"], [100, `01.01.${year}`], [160, "bis"], [200, `31.12.${year}`]]),
  ...onPage(page, 302, [[66, "1."], [76, "Lohn"], [520, "1'000.00"]]),
  ...onPage(page, 471, [[67, "8"], [74, "Bruttolohn"], [520, "1'000.00"]]),
  ...onPage(page, 533, [[64, "11."], [77, "Nettolohn"], [520, "1'000.00"]]),
];
const twoPages = [{ width: 595, height: 842 }, { width: 595, height: 842 }];

test("certificates for two periods with equal totals are not reconciled", () => {
  const r = parseLohnausweis({ pages: twoPages, words: [...yearCert(1, "2024"), ...yearCert(2, "2025")] });
  expect(r.reconciled).toBe(false);
});

test("a second certificate cut off before Ziffer 11 is not silently dropped", () => {
  const cut = [
    ...onPage(2, 302, [[66, "1."], [76, "Lohn"], [520, "2'000.00"]]),
    ...onPage(2, 471, [[67, "8"], [74, "Bruttolohn"], [520, "2'000.00"]]),
  ];
  const r = parseLohnausweis({ pages: twoPages, words: [...yearCert(1, "2025"), ...cut] });
  expect(r.reconciled).toBe(false);
});

test("a second certificate cut off before Ziffer 8 is told by its Ziffer 1", () => {
  const second = (label: string, amt: string) =>
    parseLohnausweis({ pages: twoPages, words: [...yearCert(1, "2025"), ...onPage(2, 302, [[66, "1."], [76, label], [520, amt]])] });
  expect(second("Lohn", "2'000.00").reconciled).toBe(false);
  expect(second("Salaire", "2'000.00").reconciled).toBe(false);
  expect(second("Lohn", "1'000.00").reconciled).toBe(true);
  // An attachment's numbered list is not a certificate.
  expect(second("Spesenpauschale", "500.00").reconciled).toBe(true);
});

test("a repeated page with an unreadable year row is not another period", () => {
  const page = (n: number, yearRow: boolean): Word[] => [
    ...(yearRow ? onPage(n, 114, [[112, "E"], [126, "01.01.2025"], [190, "31.12.2025"]]) : []),
    ...yearCert(n, "2025").filter((w) => w.y1 > 130),
    ...onPage(n, 700, [[76, "Ferien"], [120, "01.07.2025"], [180, "-"], [210, "31.07.2025"]]),
  ];
  const r = parseLohnausweis({ pages: twoPages, words: [...page(1, true), ...page(2, false)] });
  expect(r.reconciled).toBe(true);
});
