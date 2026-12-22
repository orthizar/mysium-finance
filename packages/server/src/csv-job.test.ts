import { expect, test } from "bun:test";
import type { CsvMapping } from "@finance/core";
import { checkStorable, pickMapping } from "./csv-job";
import { testMapping, withMapping } from "./routes/csv";

// Synthetic data only.
const mapping: CsvMapping = {
  name: "Example Bank",
  account: "CH00 0000 0000 0000 0000 0",
  accountAnchor: { line: 0, column: 2 },
  delimiter: ";",
  skipLines: 2,
  openingBalance: { line: 0, column: 1 },
  closingBalance: { line: 1, column: 1 },
  columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" },
  dateFormat: "DD.MM.YYYY",
  number: { thousands: "'", decimal: "." },
  sign: "signed",
  order: "oldest-first",
};
const file = (iban = mapping.account, closing = "955.50") =>
  [`Opening;1'000.00;${iban}`, `Closing;${closing}`, "Date;Text;Amount;Balance", "02.03.2025;Pizzeria Roma;-44.50;955.50"].join("\n");

test("one reconciling mapping is picked", () => {
  const p = pickMapping(file(), [mapping]);
  expect(p.ok).toBe(true);
  if (p.ok) expect(p.statement.txns.map((t) => t.amount)).toEqual([-4450]);
});

test("no registered mapping: refused, nothing guessed", () => {
  const p = pickMapping(file(), []);
  expect(p).toMatchObject({ ok: false });
  if (!p.ok) expect(p.reason).toMatch(/no CSV mapping is registered/);
});

test("a file of another account does not match", () => {
  const p = pickMapping(file("CH11 1111 1111 1111 1111 1"), [mapping]);
  expect(p.ok).toBe(false);
  if (!p.ok) expect(p.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["account matches the file's"]);
});

test("a file that does not reconcile does not match", () => {
  expect(pickMapping(file(undefined, "900.00"), [mapping]).ok).toBe(false);
});

test("two matching mappings are ambiguous, not resolved by order", () => {
  const p = pickMapping(file(), [mapping, { ...mapping, name: "Copy" }]);
  expect(p.ok).toBe(false);
  if (!p.ok) expect(p.reason).toMatch(/^ambiguous: Example Bank, Copy/);
});

test("a mapping without account anchor cannot be stored or used", () => {
  const { accountAnchor: _a, ...open } = mapping;
  expect(checkStorable(open)).toMatch(/accountAnchor is required/);
  expect(checkStorable({ ...mapping, name: " " })).toMatch(/name/);
  expect(checkStorable({ ...mapping, openingBalance: undefined })).toMatch(/both required/);
  expect(checkStorable(null)).toBeDefined();
  expect(checkStorable(mapping)).toBeUndefined();
  expect(pickMapping(file(), [open as CsvMapping]).ok).toBe(false);
});

test("registering a mapping of the same name replaces it", () => {
  const list = withMapping([mapping, { ...mapping, name: "Other" }], { ...mapping, account: "X" });
  expect(list.map((m) => m.name)).toEqual(["Other", "Example Bank"]);
  expect(list[1]!.account).toBe("X");
});

test("a picked mapping decides an ambiguity, but must still reconcile", () => {
  const two = [mapping, { ...mapping, name: "Copy" }];
  const p = pickMapping(file(), two, "Copy");
  expect(p.ok && p.mapping.name).toBe("Copy");
  expect(pickMapping(file(undefined, "900.00"), two, "Copy").ok).toBe(false);
  expect(pickMapping(file(), two, "Nope")).toMatchObject({ ok: false, reason: "no CSV mapping named Nope" });
});

test("testing a mapping: preview rows, parse result, problems", () => {
  const bytes = new TextEncoder().encode(file());
  const preview = testMapping(bytes, ";");
  expect(preview.total).toBe(4);
  expect(preview.rows[0]).toEqual({ line: 0, cells: ["Opening", "1'000.00", mapping.account] });
  expect(preview).not.toHaveProperty("result");
  expect(testMapping(bytes, ";", mapping).result).toMatchObject({ reconciled: true, count: 1, txns: [{ date: "2025-03-02", amount: -4450, text: "Pizzeria Roma" }] });
  // An export without a balance column stays rejected.
  expect(testMapping(bytes, ";", { ...mapping, columns: { ...mapping.columns, balance: undefined } }).result?.reconciled).toBe(false);
  expect(testMapping(new TextEncoder().encode('a;"cut'), ";").error).toMatch(/unterminated/);
});

const numbered = (n: number) => new TextEncoder().encode(Array.from({ length: n }, (_, i) => `r${i}`).join("\n"));
const shown = (n: number, skipLines?: number, footerLines?: number) => testMapping(numbered(n), ";", undefined, { skipLines, footerLines }).rows.map((r) => r.line);

test("the preview keeps both ends of a long file", () => {
  const lines = shown(1000);
  expect(lines).toHaveLength(40);
  expect(lines.at(-1)).toBe(999);
});

test("the preview follows a long preamble and a long footer", () => {
  const lines = shown(1000, 50, 25);
  expect(lines).toContain(50); // the header row
  expect(lines).toContain(51); // and bookings after it
  expect(lines).toContain(1000 - 25); // the first footer line
  expect(shown(1000, 1e9, 1e9).length).toBeLessThanOrEqual(460);
});
