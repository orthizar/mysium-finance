import { expect, test } from "bun:test";
import example from "../../mappings/example-bank.csv.json";
import { csvDate, csvRappen, parseCsv, type CsvMapping } from "./csv";

const mapping = example as CsvMapping;
const csv = (rows: string[], opening = "1'012.30", closing = "3'454.50") =>
  [`Opening balance;${opening}`, "Booking date;Value date;Description;Details;Debit;Credit;Balance", ...rows, `Closing balance;${closing}`].join("\n");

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
});

test("a file with the first or last rows cut off fails the gate", () => {
  const lines = good.split("\n");
  const rows = lines.slice(2, 5);
  expect(parseCsv(csv(rows.slice(1)), mapping).reconciled).toBe(false); // newest row cut
  expect(parseCsv(csv(rows.slice(0, 2)), mapping).reconciled).toBe(false); // oldest row cut
});

test("a mapping without both anchors does not reconcile", () => {
  const { openingBalance: _o, closingBalance: _c, ...rest } = mapping;
  expect(parseCsv(good, rest as CsvMapping).reconciled).toBe(false);
  expect(parseCsv(good, { ...rest, openingBalance: mapping.openingBalance } as CsvMapping).reconciled).toBe(false);
  expect(parseCsv(good, { ...rest, closingBalance: mapping.closingBalance, footerLines: 1 } as CsvMapping).reconciled).toBe(false);
});

test("an unreadable row fails the gate", () => {
  expect(parseCsv(csv([`15.03.2025;;Salary;;;abc;3'500.00`]), mapping).reconciled).toBe(false);
});

test("a row with both debit and credit fails the gate", () => {
  expect(parseCsv(csv([`15.03.2025;;Salary;;1.00;2.00;3.00`]), mapping).reconciled).toBe(false);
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
  expect(parseCsv(good, { ...mapping, order: "x" as never }).reconciled).toBe(false);
  expect(parseCsv("Foo;Bar\n1;2", mapping).reconciled).toBe(false);
});

test("helpers", () => {
  expect(csvDate("31.02.2025", "DD.MM.YYYY")).toBeUndefined();
  expect(csvDate("05.03.25", "DD.MM.YY")).toBe("2025-03-05");
  expect(csvDate("05.03.99", "DD.MM.YY")).toBe("1999-03-05");
  expect(csvDate("05.03.70", "DD.MM.YY")).toBe("1970-03-05");
  expect(csvRappen("1'234.5", { thousands: "'", decimal: "." })).toBeUndefined();
  expect(csvRappen("-1'234.50", { thousands: "'", decimal: "." })).toBe(-123450);
});
