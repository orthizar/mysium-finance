import { describe, expect, test } from "bun:test";
import { anchorChoices, columnChoices, emptyForm, formErrors, toBase64, toForm, toMapping, type Mapping, type Preview } from "../lib/csv-mapping";

// Synthetic data only.
const preview: Preview = {
  total: 5,
  rows: [
    { line: 0, cells: ["Opening", "1'000.00", "CH00 0000"] },
    { line: 1, cells: ["Date", "Text", "Amount", "Balance"] },
    { line: 2, cells: ["02.03.2025", "Pizzeria Roma", "-44.50", "955.50"] },
    { line: 3, cells: ["03.03.2025", "Pizzeria Roma", "-1.00", "954.50"] },
    { line: 4, cells: ["Closing", "954.50"] },
  ],
};
const mapping: Mapping = {
  name: "Example Bank",
  account: "CH000000",
  accountAnchor: { line: 0, column: 2 },
  delimiter: ";",
  skipLines: 1,
  footerLines: 1,
  header: true,
  columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" },
  dateFormat: "DD.MM.YYYY",
  number: { thousands: "'", decimal: "." },
  sign: "signed",
  openingBalance: { line: 0, column: 1 },
  closingBalance: { line: -1, column: 1 },
  order: "oldest-first",
};

describe("CSV mapping form", () => {
  test("columns come from the header row, or are numbered without one", () => {
    expect(columnChoices(preview, 1, true).map((c) => c.value)).toEqual(["Date", "Text", "Amount", "Balance"]);
    expect(columnChoices(preview, 1, false)[0]).toEqual({ value: 0, label: "Column 1: Date" });
    expect(columnChoices(undefined, 0, true)).toEqual([]);
  });

  test("anchors are only cells outside the booking rows; footer lines count from the end", () => {
    expect(anchorChoices(preview, 1, 1).map((c) => [c.value.line, c.value.column])).toEqual([[0, 0], [0, 1], [0, 2], [-1, 0], [-1, 1]]);
    expect(anchorChoices(preview, 0, 0)).toEqual([]);
  });

  test("a stored mapping survives a round trip through the form", () => {
    expect(JSON.parse(JSON.stringify(toMapping(toForm(mapping))))).toEqual(mapping);
  });

  test("the export's currency is stored, and left out for francs", () => {
    expect(toMapping(toForm({ ...mapping, currency: "EUR" })).currency).toBe("EUR");
    expect(toMapping({ ...toForm(mapping), currency: "CHF" }).currency).toBeUndefined();
  });

  test("where the file states its currency survives a round trip", () => {
    const checked = { ...mapping, currencyAnchor: { line: 0, column: 2 }, columns: { ...mapping.columns, currency: "Ccy" } };
    expect(toMapping(toForm(checked))).toMatchObject({ currencyAnchor: { line: 0, column: 2 }, columns: { currency: "Ccy" } });
  });

  test("an export without a balance column cannot be saved", () => {
    expect(formErrors(toForm(mapping))).toEqual({});
    expect(formErrors({ ...toForm(mapping), balance: null }).balance).toMatch(/cannot be imported/);
    expect(Object.keys(formErrors(emptyForm))).toContain("accountAnchor");
  });

  test("base64 keeps the bytes, also beyond one chunk", () => {
    const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 256);
    expect(Buffer.from(toBase64(bytes), "base64").equals(Buffer.from(bytes))).toBe(true);
  });
});
