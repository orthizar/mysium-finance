import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { depotNumber, parseDep } from ".";

// One synthetic line per entry: tokens are laid out left to right, 6 pt apart.
function doc(lines: string[][]): PdfText {
  const words: Word[] = [];
  lines.forEach((tokens, i) => {
    let x = 40;
    for (const text of tokens) {
      words.push({ page: 1, text, x0: x, x1: x + text.length * 4, y0: 100 + i * 20, y1: 108 + i * 20 });
      x += text.length * 4 + 6;
    }
  });
  return { pages: [{ width: 595, height: 842 }], words };
}

const feeLines = (total = "4.68", depot: string[] = ["Depot-Nr.:", "123.456.789"]) => [
  ["Gebührenbelastung"],
  ["Datum:", "31.03.2025"],
  depot,
  ["Depotgebühren"],
  ["Januar", "1.56"],
  ["Februar", "1.56"],
  ["März", "1.56"],
  ["Depotgebühren", "inkl.", "MWST", "4.68"],
  ["Total", total],
];
const feeDoc = (total: string, depot?: string[]) => doc(feeLines(total, depot));

test("a custody fee document reconciles and carries its depot number", () => {
  const r = parseDep(feeDoc("4.68"));
  expect(r.reconciled).toBe(true);
  expect(r.account).toBe("123.456.789");
  expect(r.trades).toEqual([{ kind: "fee", date: "2025-03-31", gross: 468, commission: 0, tax: 0, total: -468 }]);
});

test("a custody fee whose Total disagrees does not reconcile", () => {
  expect(parseDep(feeDoc("4.80")).reconciled).toBe(false);
});

test("a document without a depot line has no account", () => {
  expect(parseDep(feeDoc("4.68", ["Kunde:", "MUSTER", "ANNA"])).account).toBeUndefined();
});

test("depotNumber needs a number after the label", () => {
  expect(depotNumber(["Depot Nr 12345"])).toBe("12345");
  expect(depotNumber(["Depotnummer: 987.654"])).toBe("987.654");
  expect(depotNumber(["Depotauszug per 31.03.2025", "Depotgebühren", "Depotgebühren inkl. MWST 4.68"])).toBeUndefined();
});

test("depotNumber reads the fund documents' \"Depot 99-999999-9\", without a label", () => {
  expect(depotNumber(["Depot 12-345678-9"])).toBe("12-345678-9");
  expect(depotNumber(["Muster Anna Depot 12-345678-9 Datum: 14.01.2026"])).toBe("12-345678-9");
  // Only that shape: a year, date, amount or other number after the word is none.
  expect(depotNumber(["Depot 2025", "Depot 14.01.2026", "Depot 1 000.00", "Depot 12-345678", "Depot 12-345678-90", "Depot 12-345678-9.1"])).toBeUndefined();
  expect(depotNumber(["Depotauszug 12-345678-9", "Depotgebühren 12-345678-9"])).toBeUndefined();
});

test("a fee bill with an unlabelled depot line names its depot", () => {
  expect(parseDep(doc(feeLines("4.68", ["Depot", "12-345678-9"])))).toMatchObject({ reconciled: true, account: "12-345678-9" });
});

test("depotNumber stops at a trailing date, text or number", () => {
  expect(depotNumber(["Depot-Nr. 123.456 14.01.2026"])).toBe("123.456");
  expect(depotNumber(["Depot-Nr.: 123.456 Datum: 14.01.2026"])).toBe("123.456");
  expect(depotNumber(["Depot-Nr. 123-456 789"])).toBe("123-456");
  expect(depotNumber(["Depot-Nr. 123.456."])).toBe("123.456");
});

test("a custody fee cut off before its totals does not reconcile", () => {
  expect(parseDep(doc([["Gebührenbelastung"], ["Datum:", "31.03.2025"]])).reconciled).toBe(false);
});

const trade = (date: string, isin: string) => [
  ["Transaktionsabrechnung", "Fondssparplan"],
  ["Datum:", date],
  ["Position", "Anteile", "Kurs"],
  // A long name keeps the figures right of x = 300, where the parser reads them.
  ["Muster Fonds Muster Fonds Muster Fonds Muster Fonds Muster Fonds Muster Fonds", "10.000", "100.00"],
  ["ISIN", isin],
  ["Kurswert", "1'000.00"],
  ["Total", "1'000.00"],
];

test("two trades in one file do not reconcile: only the first would be read", () => {
  const first = trade("14.03.2025", "CH0000000001");
  expect(parseDep(doc(first)).reconciled).toBe(true);
  expect(parseDep(doc([...first, ...trade("14.04.2025", "CH0000000001")])).reconciled).toBe(false);
  expect(parseDep(doc([...first, ...trade("14.03.2025", "CH0000000002")])).reconciled).toBe(false);
});

test("two holdings statements in one file do not reconcile", () => {
  const list = (date: string) => [["Depotauszug", "per", date], ["Positionsliste"], ["Total", "0.00"]];
  expect(parseDep(doc(list("31.12.2024"))).reconciled).toBe(true);
  expect(parseDep(doc([...list("31.12.2024"), ...list("31.12.2025")])).reconciled).toBe(false);
});

test("a layout is not rejected over lines it does not read", () => {
  const isins = [["ISIN", "CH0000000001"], ["ISIN", "CH0000000002"]];
  const dates = [["Datum:", "14.01.2026"], ["Datum:", "15.01.2026"]];
  const kurswerte = [["Kurswert", "1.00"], ["Kurswert", "2.00"]];
  const tax = [["E-Steuerauszug", "2025"], ...dates, ...isins, ...kurswerte];
  expect(parseDep(doc(tax)).reconciled).toBe(true);
  const holdings = [["Depotauszug", "per", "31.12.2025"], ["Positionsliste"], ["Total", "0.00"], ...isins, ...dates];
  expect(parseDep(doc(holdings)).reconciled).toBe(true);
  expect(parseDep(doc([...feeLines(), ...isins])).reconciled).toBe(true);
});

test("two depot numbers in one file do not reconcile", () => {
  const with_ = (second: string) => doc([...feeLines(), ["Depot-Nr.:", second]]);
  expect(parseDep(with_("987.654.321")).reconciled).toBe(false);
  expect(parseDep(with_("123-456-789")).reconciled).toBe(true);
});

test("two trades are told apart when the date does not start its line", () => {
  const midLine = (date: string) => trade(date, "CH0000000001").map((l) => (l[0] === "Datum:" ? ["Bern,", ...l] : l));
  expect(parseDep(doc(midLine("14.03.2025"))).reconciled).toBe(true);
  expect(parseDep(doc([...midLine("14.03.2025"), ...midLine("14.04.2025")])).reconciled).toBe(false);
  // Differently labelled dates on one document are not two documents.
  const labelled = [...midLine("14.03.2025"), ["Valuta-Datum:", "17.03.2025"]];
  expect(parseDep(doc(labelled)).reconciled).toBe(true);
});
