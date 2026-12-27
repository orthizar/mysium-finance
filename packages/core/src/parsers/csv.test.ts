import { expect, test } from "bun:test";
import example from "../../mappings/example-bank.csv.json";
import { cleanMapping, csvDate, csvRappen, decodeCsv, normaliseAccount, parseCsv, type CsvMapping } from "./csv";

const mapping = example as CsvMapping;
/** Names of the checks that failed. */
const failed = (s: { checks: { name: string; ok: boolean }[] }) => s.checks.filter((c) => !c.ok).map((c) => c.name);
const csv = (rows: string[], opening = "1'012.30", closing = "3'454.50") =>
  [`Opening balance;${opening};CH00 0000 0000 0000 0000 0`, "Booking date;Value date;Description;Details;Debit;Credit;Balance", ...rows, `Closing balance;${closing}`].join("\n");

// Synthetic data only. Newest first; opening balance 1'012.30 before the groceries.
const good = csv([
  `20.03.2025;20.03.2025;Pizzeria Roma;"Dinner; MUSTER ANNA";45.50;;3'454.50`,
  `15.03.2025;15.03.2025;Salary;Muster AG;;2'500.00;3'500.00`,
  `02.03.2025;03.03.2025;Groceries;Coop;12.30;;1'000.00`,
]);

test("example mapping parses and reconciles", () => {
  const s = parseCsv(good, mapping);
  expect(s.checks.filter((c) => !c.ok)).toEqual([]);
  expect(s.reconciled).toBe(true);
  expect(s.opening).toBe(101230);
  expect(s.closing).toBe(345450);
  expect(s.txns.map((t) => t.amount)).toEqual([-1230, 250000, -4550]);
  expect(s.txns[2]!.text).toBe("Pizzeria Roma Dinner; MUSTER ANNA");
  expect(s.txns[0]!.valueDate).toBe("2025-03-03");
  expect(s.periodStart).toBe("2025-03-02");
});

test("a wrong balance fails the gate", () => {
  const s = parseCsv(
    csv([`15.03.2025;15.03.2025;Salary;Muster AG;;2'500.00;3'600.00`, `02.03.2025;03.03.2025;Groceries;Coop;12.30;;1'000.00`]),
    mapping,
  );
  expect(s.reconciled).toBe(false);
  expect(failed(s)).toContain("each balance = previous balance + amount");
  expect(failed(s)).not.toContain("all rows readable");
});

test("a file with the first or last rows cut off fails the gate", () => {
  const rows = good.split("\n").slice(2, 5);
  // Newest row cut: the chain still holds, only the statement's closing balance disagrees.
  const newestCut = parseCsv(csv(rows.slice(1)), mapping);
  expect(failed(newestCut)).toEqual(["closing balance matches the statement's"]);
  // Oldest row cut: only the statement's opening balance disagrees.
  const oldestCut = parseCsv(csv(rows.slice(0, 2)), mapping);
  expect(failed(oldestCut)).toEqual(["opening balance matches the statement's"]);
});

test("anchors on booking rows are rejected, so truncation cannot hide", () => {
  const base: CsvMapping = {
    name: "t",
    account: "x",
    columns: { date: 0, text: [1], amount: 2, balance: 3 },
    header: false,
    dateFormat: "YYYY-MM-DD",
    number: { decimal: "." },
    sign: "signed",
    order: "oldest-first",
    openingBalance: { line: 0, column: 3 },
    closingBalance: { line: -1, column: 3 },
  };
  // Closing anchor on the last booking row with footerLines 0: dropping the newest row still "reconciles" without the rule.
  const cut = "2025-01-02,Coffee,-4.50,95.50";
  const closing = parseCsv(cut, { ...base, skipLines: 1 });
  expect(closing.reconciled).toBe(false);
  expect(failed(closing)[0]).toMatch(/^valid mapping: closingBalance must lie outside the booking rows/);
  const opening = parseCsv(cut, { ...base, closingBalance: { line: -1, column: 1 }, footerLines: 1 });
  expect(failed(opening)[0]).toMatch(/^valid mapping: openingBalance must lie outside the booking rows/);
  // Footer anchor deeper than footerLines is a booking row too.
  expect(failed(parseCsv(cut, { ...base, openingBalance: { line: 0, column: 1 }, skipLines: 1, closingBalance: { line: -2, column: 1 }, footerLines: 1 }))[0]).toMatch(/closingBalance must lie outside/);
});

test("a mapping without both anchors does not reconcile", () => {
  const { openingBalance: _o, closingBalance: _c, ...rest } = mapping;
  for (const m of [rest, { ...rest, openingBalance: mapping.openingBalance }, { ...rest, closingBalance: mapping.closingBalance }]) {
    const s = parseCsv(good, m as CsvMapping);
    expect(s.reconciled).toBe(false);
    expect(failed(s)[0]).toMatch(/^valid mapping: openingBalance and closingBalance are both required/);
  }
});

test("a malformed JSON mapping fails the gate instead of throwing", () => {
  const bads: unknown[] = [
    { ...mapping, columns: { ...mapping.columns, text: "Description" } },
    { ...mapping, columns: { ...mapping.columns, date: {} } },
    { ...mapping, delimiter: '"' },
    { ...mapping, delimiter: ";;" },
    { ...mapping, skipLines: 1.5 },
    { ...mapping, openingBalance: { line: "0", column: 1 } },
    { ...mapping, number: { decimal: 5 } },
    { ...mapping, account: 7 },
    null,
  ];
  for (const m of bads) {
    const s = parseCsv(good, m as CsvMapping);
    expect(s.reconciled).toBe(false);
    expect(failed(s)[0]).toMatch(/^valid mapping:/);
  }
});

test("a mapping names the export's currency; CHF when it names none", () => {
  const eur = parseCsv(good, { ...mapping, currency: "EUR" });
  expect(eur.reconciled).toBe(true);
  expect(eur.currency).toBe("EUR");
  expect(eur.txns.every((t) => t.currency === "EUR")).toBe(true);
  const chf = parseCsv(good, mapping);
  expect(chf.currency).toBeUndefined();
  expect(chf.txns.every((t) => t.currency === "CHF")).toBe(true);
  expect(cleanMapping({ ...mapping, currency: "USD" }).currency).toBe("USD");
});

test("a currency outside the list is rejected", () => {
  expect(failed(parseCsv(good, { ...mapping, currency: "JPY" as never }))[0]).toMatch(/currency must be one of/);
});

test("the account anchor must match the file", () => {
  const s = parseCsv(good, { ...mapping, account: "CH11 1111 1111 1111 1111 1" });
  expect(failed(s)).toEqual(["account matches the file's"]);
});

test("blank lines: ignored between bookings, counted as records for anchors", () => {
  const lines = good.split("\n");
  const withBlank = [...lines.slice(0, 3), "", ...lines.slice(3)].join("\n");
  expect(parseCsv(withBlank, mapping).reconciled).toBe(true);
  // A blank line at the top is a record: it shifts every position, so the header is no longer where the mapping says.
  const shifted = parseCsv("\n" + good, mapping);
  expect(shifted.reconciled).toBe(false);
  expect(failed(shifted)).toEqual(["all mapped columns found in the header"]);
  // A quoted newline is one record.
  const quoted = good.replace("Dinner; MUSTER ANNA", "Dinner;\nMUSTER ANNA");
  expect(parseCsv(quoted, mapping).reconciled).toBe(true);
});

test("a 0.00 in the unused debit or credit column counts as empty", () => {
  const s = parseCsv(
    csv([`15.03.2025;15.03.2025;Salary;Muster AG;0.00;2'500.00;3'500.00`, `02.03.2025;03.03.2025;Groceries;Coop;12.30;0.00;1'000.00`], "1'012.30", "3'500.00"),
    mapping,
  );
  expect(failed(s)).toEqual([]);
  expect(s.txns.map((t) => t.amount)).toEqual([-1230, 250000]);
});

test("no bookings: reconciles only when opening equals closing", () => {
  expect(parseCsv(csv([], "10.00", "10.00"), mapping).reconciled).toBe(true);
  const s = parseCsv(csv([], "10.00", "11.00"), mapping);
  expect(failed(s)).toEqual(["opening + bookings = closing"]);
});

test("an unreadable anchor fails with numeric checks", () => {
  const s = parseCsv(csv(good.split("\n").slice(2, 5), "n/a"), mapping);
  expect(failed(s)).toEqual(["opening balance readable"]);
  expect(s.checks.every((c) => Number.isFinite(c.expected) && Number.isFinite(c.actual))).toBe(true);
  expect(JSON.parse(JSON.stringify(s.checks))).toEqual(s.checks);
});

test("an unreadable row fails the gate", () => {
  const s = parseCsv(csv([`15.03.2025;;Salary;;;abc;3'500.00`]), mapping);
  expect(failed(s)).toContain("all rows readable");
});

test("a row with both debit and credit fails the gate", () => {
  const s = parseCsv(csv([`15.03.2025;;Salary;;1.00;2.00;3.00`]), mapping);
  expect(failed(s)).toContain("all rows readable");
});

test("inverted sign, comma decimals, no header, oldest first", () => {
  const m: CsvMapping = {
    name: "t",
    account: "x",
    columns: { date: 0, text: [1], amount: 2, balance: 3 },
    header: false,
    dateFormat: "YYYY-MM-DD",
    number: { thousands: ".", decimal: "," },
    sign: "inverted",
    order: "oldest-first",
    openingBalance: { line: 0, column: 1 },
    closingBalance: { line: -1, column: 1 },
    footerLines: 1,
    skipLines: 1,
  };
  const s = parseCsv(`Opening,"100,00"\n2025-01-02,Coffee,"4,50","95,50"\n2025-01-03,Rent,"1.000,00","-904,50"\nClosing,"-904,50"`, m);
  expect(s.reconciled).toBe(true);
  expect(s.opening).toBe(10000);
  expect(s.txns.map((t) => t.amount)).toEqual([-450, -100000]);
});

test("an invalid mapping or a missing column does not parse", () => {
  expect(failed(parseCsv(good, { ...mapping, order: "x" as never }))[0]).toMatch(/^valid mapping: order/);
  expect(failed(parseCsv("Foo;Bar\n1;2", mapping))).toEqual(["all mapped columns found in the header"]);
});

test("helpers", () => {
  expect(csvDate("31.02.2025", "DD.MM.YYYY")).toBeUndefined();
  expect(csvDate("05.03.25", "DD.MM.YY")).toBe("2025-03-05");
  expect(csvDate("05.03.99", "DD.MM.YY")).toBe("1999-03-05");
  expect(csvDate("05.03.70", "DD.MM.YY")).toBe("1970-03-05");
  expect(csvRappen("1'234.5", { thousands: "'", decimal: "." })).toBeUndefined();
  expect(csvRappen("-1'234.50", { thousands: "'", decimal: "." })).toBe(-123450);
});

test("failure path: a file cut off inside a quoted field fails instead of swallowing the rest", () => {
  const cut = good + '\n02.03.2025;02.03.2025;"Groceries; Coop';
  const s = parseCsv(cut, mapping);
  expect(s.reconciled).toBe(false);
  expect(failed(s)[0]).toMatch(/^parsed without error: unterminated quoted field/);
  expect(s.txns).toEqual([]);
});

test("failure path: a last row cut mid-line is unreadable", () => {
  const s = parseCsv(csv([`15.03.2025;15.03.2025;Salary;Muster AG;;2'500.00;3'500.00`, `02.03.2025;03.03.2025;Groceries;Coop;12.30`]), mapping);
  expect(s.reconciled).toBe(false);
  expect(failed(s)).toContain("all rows readable");
});

test("a quote inside an unquoted field is a literal character", () => {
  const s = parseCsv(csv([`02.03.2025;03.03.2025;Kiosk 5" Zoll;Coop;12.30;;1'000.00`], "1'012.30", "1'000.00"), mapping);
  expect(s.reconciled).toBe(true);
  expect(s.txns[0]!.text).toBe('Kiosk 5" Zoll Coop');
});

test("a duplicated row breaks the balance chain, a genuine twin booking does not", () => {
  const row = `02.03.2025;03.03.2025;Groceries;Coop;12.30;;1'000.00`;
  const dup = parseCsv(csv([row, row], "1'012.30", "1'000.00"), mapping);
  expect(dup.reconciled).toBe(false);
  expect(failed(dup)).toContain("each balance = previous balance + amount");
  // Two identical purchases on one day are two bookings, each with its own running balance.
  const twin = parseCsv(
    csv([`02.03.2025;03.03.2025;Groceries;Coop;12.30;;987.70`, `02.03.2025;03.03.2025;Groceries;Coop;12.30;;1'000.00`], "1'012.30", "987.70"),
    mapping,
  );
  expect(twin.reconciled).toBe(true);
  expect(twin.txns).toHaveLength(2);
});

test("amount formats that would misread a separator are rejected", () => {
  const ch = { thousands: "'", decimal: "." };
  for (const bad of ["1'23.50", "12'34'56.00", "1''234.50", "1 234.50", "1234'.50", "1.234,50", "12.5", "12", "1e3.00", "--1.00", "1,00.50"]) expect(csvRappen(bad, ch)).toBeUndefined();
  expect(csvRappen("1’234.50", ch)).toBe(123450); // typographic apostrophe
  expect(csvRappen("1234.50", ch)).toBe(123450); // ungrouped is fine
  expect(Object.is(csvRappen("-0.00", ch), 0)).toBe(true);
  expect(csvRappen("99999999999999999.00", ch)).toBeUndefined(); // beyond safe integers
  const de = { thousands: ".", decimal: "," };
  expect(csvRappen("1.234,50", de)).toBe(123450);
  expect(csvRappen("1,234.50", de)).toBeUndefined();
  const sp = { thousands: " ", decimal: "," };
  expect(csvRappen("1 234,50", sp)).toBe(123450);
  expect(csvRappen("1 2 34,50", sp)).toBeUndefined();
  expect(failed(parseCsv(good, { ...mapping, number: { thousands: ".", decimal: "." } }))[0]).toMatch(/must differ/);
});

test("a UTF-8 BOM is ignored and encodings decode", () => {
  expect(parseCsv("﻿" + good, mapping).reconciled).toBe(true);
  expect(decodeCsv(new TextEncoder().encode("Zürich"))).toBe("Zürich");
  expect(decodeCsv(Uint8Array.from([0x5a, 0xfc, 0x72]))).toBe("Zür"); // Windows-1252
  expect(decodeCsv(Uint8Array.from([0xff, 0xfe, 0x41, 0x00]))).toBe("A"); // UTF-16LE
});

test("the account is stored the way the PDF parsers store it: no spaces, upper case", () => {
  const s = parseCsv(good, { ...mapping, account: "ch00 0000 0000 0000 0000 0" });
  expect(s.reconciled).toBe(true);
  expect(s.account).toBe("CH0000000000000000000");
  expect(normaliseAccount(" ch00 0000 ")).toBe("CH000000");
  expect(failed(parseCsv(good, { ...mapping, account: "  " }))[0]).toMatch(/account must not be empty/);
});

test("digits as separators, oversized mappings and unknown fields", () => {
  expect(failed(parseCsv(good, { ...mapping, number: { thousands: "'", decimal: "5" } }))[0]).toMatch(/must not be digits/);
  expect(failed(parseCsv(good, { ...mapping, number: { thousands: "0", decimal: "." } }))[0]).toMatch(/must not be digits/);
  expect(failed(parseCsv(good, { ...mapping, name: "x".repeat(9000) }))[0]).toMatch(/larger than 8 KB/);
  const clean = cleanMapping({ ...mapping, account: "ch00 1", evil: "x", columns: { ...mapping.columns, extra: 1 } } as never);
  expect(JSON.stringify(clean)).not.toContain("evil");
  expect(JSON.stringify(clean)).not.toContain("extra");
  expect(clean.account).toBe("CH001");
});

test("formula-looking text is kept as plain text, never evaluated or altered", () => {
  const s = parseCsv(csv([`02.03.2025;03.03.2025;=HYPERLINK("x");Coop;12.30;;1'000.00`], "1'012.30", "1'000.00"), mapping);
  expect(s.txns[0]!.text).toBe('=HYPERLINK("x") Coop');
});

test("a mapping may read the currency from a cell or a column; a mismatch fails", () => {
  const cell = { ...mapping, currencyAnchor: { line: 0, column: 3 } };
  const stating = (code: string) => good.replace("CH00 0000 0000 0000 0000 0", `CH00 0000 0000 0000 0000 0;Currency: ${code}`);
  const name = "the file states the mapping's currency";
  expect(parseCsv(stating("CHF"), cell).reconciled).toBe(true);
  expect(failed(parseCsv(stating("EUR"), cell))).toEqual([name]);
  expect(failed(parseCsv(good, cell))).toEqual([name]);
  expect(parseCsv(stating("EUR"), { ...cell, currency: "EUR" }).reconciled).toBe(true);
  const column: CsvMapping = { ...mapping, columns: { ...mapping.columns, currency: "Details" } };
  const all = good.replace(/"Dinner; MUSTER ANNA"|Muster AG|Coop/g, "CHF");
  expect(parseCsv(all, column).reconciled).toBe(true);
  expect(failed(parseCsv(all.replace(";CHF;", ";EUR;"), column))).toEqual([name]);
  expect(cleanMapping(column).columns.currency).toBe("Details");
  expect(cleanMapping(cell).currencyAnchor).toEqual(cell.currencyAnchor);
  expect(failed(parseCsv(good, { ...mapping, currencyAnchor: { line: 3, column: 0 } }))[0]).toMatch(/^valid mapping: currencyAnchor/);
});
