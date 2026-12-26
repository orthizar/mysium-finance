/** Every name and figure here is invented. */
import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { kindFromName } from "../..";
import { parser, parsePillar3a } from ".";

/** A line of [x0, text] cells at height y; words are 4.8 pt per letter. */
type Row = [number, ...[number, string][]];

const doc = (...pages: Row[][]): PdfText => ({
  pages: pages.map(() => ({ width: 595, height: 842 })),
  words: pages.flatMap((rows, i): Word[] => rows.flatMap(([y, ...cells]) => cells.map(([x0, text]) => ({ page: i + 1, text, x0, x1: x0 + text.length * 4.8, y0: y - 8, y1: y })))),
});

const TITLE: Row = [40, [50, "Bescheinigung über Vorsorgebeiträge"]];
const YEAR: Row = [385, [485, "Année"], [530, "2025"]];
const HEAD: Row = [406, [400, "Jahr - Année - Anno"]];
const line = (amount: string, y = 418): Row => [y, [62, "V000000001"], [400, "2019"], [445, "2050"], [530, amount]];
const sumLine = (amount: string): Row => [535, [66, "Total Beiträge an die Säule 3a"], [530, amount]];
const cert = (total = "1'500.00"): Row[] => [TITLE, YEAR, HEAD, line("1'000.00"), line("500.00", 430), sumLine(total)];
const failed = (pdf: PdfText) => parsePillar3a(pdf).checks.filter((c) => !c.ok).map((c) => c.name);

test("the lines add up to the certificate's total", () => {
  const r = parsePillar3a(doc(cert()));
  expect(r.reconciled).toBe(true);
  expect(r.fields).toEqual({ year: 2025, provider: "", contributions: 150000 });
  expect(r.date).toBe("2025-12-31");
});

test("a total that differs from the lines goes to review", () => {
  expect(failed(doc(cert("1'600.00")))).toEqual(["contribution lines = certificate total"]);
});

test("no total: review, and nothing is guessed from the lines", () => {
  const r = parsePillar3a(doc([TITLE, YEAR, HEAD, line("1'000.00")]));
  expect(r.reconciled).toBe(false);
  expect(r.fields.contributions).toBe(0);
  expect(failed(doc([TITLE, YEAR, HEAD, line("1'000.00"), sumLine("")]))).toContain("certificate total found");
});

test("an unreadable line or a missing year goes to review", () => {
  expect(failed(doc([TITLE, YEAR, HEAD, line("1'0O0.00"), sumLine("1'000.00")]))).toContain("contribution lines = certificate total");
  expect(failed(doc([TITLE, HEAD, line("10.00"), sumLine("10.00")]))).toEqual(["contribution year found"]);
});

test("a scan's letter-spaced figures and whole francs are read", () => {
  const r = parsePillar3a(doc([TITLE, YEAR, HEAD, [418, [522, "1"], [533, "0 0 0 . 0 0"]], sumLine("1 000.-")]));
  expect(r.reconciled).toBe(true);
  expect(r.fields.contributions).toBe(100000);
});

test("a copy of the certificate is accepted, a different second one is not", () => {
  expect(parsePillar3a(doc(cert(), cert())).reconciled).toBe(true);
  expect(failed(doc(cert(), [TITLE, YEAR, HEAD, line("7.00"), sumLine("7.00")]))).toEqual(["certificate 2 is a copy of the first"]);
});

test("found behind a cover letter, whatever the file is called", () => {
  const pdf = doc([[40, [50, "Sehr geehrte Frau MUSTER"]]], cert());
  expect(parser.detect({ name: "scan.pdf", mime: "application/pdf", pdf })?.confidence).toBe(0.9);
  expect(parsePillar3a(pdf).reconciled).toBe(true);
  expect(parser.detect({ name: "scan.pdf", mime: "application/pdf", pdf: doc([TITLE]) })).toBeNull();
});

test("file names", () => {
  for (const n of ["pillar3a_2025.pdf", "2025_Vorsorgebescheinigung.pdf", "Bescheinigung Säule 3a.pdf"]) expect(kindFromName(n)).toBe("pillar3a");
  for (const n of ["Vorsorgeausweis_2025.pdf", "Lohnausweis.pdf"]) expect(kindFromName(n)).not.toBe("pillar3a");
});

test("two policies with the same amounts are not copies of each other", () => {
  const policy = (n: string): Row[] => [TITLE, YEAR, HEAD, [418, [62, n], [530, "500.00"]], sumLine("500.00")];
  expect(failed(doc(policy("V000000001"), policy("V000000002")))).toEqual(["certificate 2 is a copy of the first"]);
  const at = (name: string): Row[] => [TITLE, [191, [70, name]], YEAR, HEAD, line("500.00"), sumLine("500.00")];
  expect(parsePillar3a(doc(at("Muster Stiftung A"), at("Muster Stiftung B"))).reconciled).toBe(false);
});

test("a cover letter that quotes the form's title is not a certificate", () => {
  const letter: Row[] = [[200, [50, "Sie erhalten die Bescheinigung über Vorsorgebeiträge."]]];
  expect(parsePillar3a(doc(letter, cert())).reconciled).toBe(true);
  expect(parsePillar3a(doc(cert(), letter)).reconciled).toBe(true);
  expect(failed(doc(letter))).toContain("certificate total found");
});

test("thousands printed left of the amount column are not dropped", () => {
  const split = (y: number, x: number): Row => [y, [x, "12"], [496, "345.00"]];
  const total = (x: number): Row => [535, [66, "Total Beiträge an die Säule 3a"], [x, "12"], [496, "345.00"]];
  const r = parsePillar3a(doc([TITLE, YEAR, HEAD, split(418, 482), total(482)]));
  expect(r.reconciled).toBe(true);
  expect(r.fields.contributions).toBe(1234500);
  // Too far apart to be sure it is one figure: review, never the right half alone.
  const apart = parsePillar3a(doc([TITLE, YEAR, HEAD, split(418, 470), total(470)]));
  expect(apart.reconciled).toBe(false);
  expect(apart.fields.contributions).toBe(0);
});

test("a file name with 3a in it is not enough", () => {
  for (const n of ["Steuerbescheinigung_2023a.pdf", "Bescheinigung Weg 13a.pdf", "3a_Zinsbescheinigung.pdf", "Bescheinigung Säule 13a.pdf"]) expect(kindFromName(n)).not.toBe("pillar3a");
  for (const n of ["Bescheinigung_Vorsorge_2025.pdf", "Bescheinigung pilier 3a.pdf", "Saeule-3a-Bescheinigung.pdf", "Bescheinigung Säule 3a.pdf".normalize("NFD")]) expect(kindFromName(n)).toBe("pillar3a");
});
