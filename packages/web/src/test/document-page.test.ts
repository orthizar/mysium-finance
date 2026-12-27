import { expect, test } from "bun:test";
import { checkCurrency, checkFigure, countingNote, fieldItems } from "../lib/document-page";
import { money } from "../lib/format";

const box = { page: 1, x0: 0, y0: 0, x1: 1, y1: 1 };

test("fields: empty ones are left out, the tax year is not money, boxes follow their field", () => {
  const items = fieldItems({ taxYear: 2025, gross: 100_00, other: 0, canton: "BE", expenses: "" }, [{ label: "gross", box }]);
  expect(items.map((i) => i.id)).toEqual(["taxYear", "gross", "canton"]);
  expect(items[0]).toMatchObject({ value: "", sub: "2025" });
  expect(items[1]!.boxes).toEqual([box]);
});

test("fields: a count, a rate and a year are never written as money", () => {
  expect(fieldItems({ payments: 4, rate: 9.5, year: 2026, total: 100_00 }, []).map((i) => [i.title, i.sub ?? i.value])).toEqual([
    ["Payments", "4"],
    ["Interest rate", "9.5 %"],
    ["Tax year", "2026"],
    ["Total", money(100_00)],
  ]);
});

test("fields: a benefit statement names the billing and keeps an unused franchise", () => {
  const items = fieldItems({ tiers: "garant", claims: 2, franchiseUsed: 0, franchiseMax: 500_00, costShareYear: 2025, youOwe: 0 }, []);
  expect(items.map((i) => [i.title, i.sub ?? i.value])).toEqual([
    ["Billing", "Tiers garant: reimbursed to you"],
    ["Claims", "2"],
    ["Franchise used so far", money(0)],
    ["Franchise per year", money(500_00)],
    ["Cost share year", "2025"],
  ]);
});

test("the note never calls a receipt or evidence a booking", () => {
  expect(countingNote({ kind: "receipt", archived: false, evidence: false, booked: 0 })).toContain("never a new booking");
  expect(countingNote({ kind: "lohnausweis", archived: false, evidence: true, booked: 0 })).toContain("Evidence only");
});

test("a check's figure follows its unit, not its name or kind", () => {
  const of = (unit: "money" | "count", v: number, kind?: "total" | "field") => checkFigure({ name: "x", expected: v, actual: v, unit, kind }, v);
  expect(of("money", 123400)).toBe(money(123400));
  expect(of("money", 1)).toBe(money(1));
  expect(of("count", 12, "total")).toBe("12");
});

test("a check stored before units existed is still read from its kind and name", () => {
  const of = (name: string, v: number, kind?: "total" | "field") => checkFigure({ name, expected: v, actual: v, kind }, v);
  expect(of("credit sum on the account", 123400, "total")).toBe(money(123400));
  expect(of("account found", 0, "field")).toBe("0");
  expect(of("entry count matches file", 12)).toBe("12");
  expect(of("fee totals found", 1, "total")).toBe("1");
  // The few figures the parsers check without calling them totals.
  for (const name of ["opening + bookings = closing", "net of entries matches file", "debit sum matches file", "Ziffer 2 subtotal = its lines", "certificate 2 repeats net (11)"]) expect(of(name, 5000, "field")).toBe(money(5000));
});

test("a check of another section or statement is shown in that one's currency", () => {
  expect(checkCurrency("EUR: debits = Total Belastung", undefined)).toBe("EUR");
  expect(checkCurrency("CHF: debits = Total Belastung", "USD")).toBe("CHF");
  expect(checkCurrency("statement 2 (CH9300762011623852957 EUR, 2025-01-01 to 2025-01-31): opening + entries = closing", undefined)).toBe("EUR");
  expect(checkCurrency("statement 1 (no account, ? to ?): opening + entries = closing", "USD")).toBe("CHF");
  expect(checkCurrency("opening + bookings = closing", "USD")).toBe("USD");
});
