import { expect, test } from "bun:test";
import { check, evidence, total, type Check, type ParsedStatement } from "./common";
import type { CsvMapping } from "./csv";
import { enforce } from "./host";
import { kindFromName, parse, parseCamt053, parseCsv } from "./index";

const statement = (checks: Check[], over: Partial<ParsedStatement> = {}): ParsedStatement => ({
  kind: "account",
  account: "X",
  opening: 0,
  closing: 0,
  txns: [],
  checks,
  reconciled: true, // whatever the parser claims is ignored
  ...over,
});

test("no checks never reconcile", () => {
  expect(enforce(statement([])).reconciled).toBe(false);
  expect(enforce(statement([], { proof: true })).reconciled).toBe(false);
});

test("a statement needs a check against a printed total", () => {
  const r = enforce(statement([check("found", 1, 1)]));
  expect(r.reconciled).toBe(false);
  expect(r.checks.at(-1)).toMatchObject({ name: "a check against a printed total", ok: false });
  expect(enforce(statement([total("sum", 5, 5)])).reconciled).toBe(true);
  expect(enforce(statement([total("sum", 5, 6)])).reconciled).toBe(false);
});

test("a proof and evidence without rows may rest on field checks; evidence with trades may not", () => {
  expect(enforce(statement([check("one booking", 1, 1)], { proof: true })).reconciled).toBe(true);
  expect(enforce(evidence("e", [check("found", 1, 1)])).reconciled).toBe(true);
  const trades = [{ kind: "buy" as const, date: "2026-01-01", gross: 1, commission: 0, tax: 0, total: -1 }];
  expect(enforce(evidence("e", [check("found", 1, 1)], { trades })).reconciled).toBe(false);
  expect(enforce(evidence("e", [total("sum", 1, 1)], { trades })).reconciled).toBe(true);
});

test("a difference is accepted only within a tolerance that states its reason", () => {
  const off = (tolerance?: Check["tolerance"]): Check => ({ name: "sum", expected: 100, actual: 101, ok: true, kind: "total", tolerance });
  expect(enforce(statement([off()])).reconciled).toBe(false);
  expect(enforce(statement([off({ rappen: 1, reason: " " })])).reconciled).toBe(false);
  expect(enforce(statement([off({ rappen: 1, reason: "rounding" })])).reconciled).toBe(true);
});

test("text parsers are gated by the host and stay out of PDF routing", () => {
  const camt = "<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>CH9300762011623852957</IBAN></Id></Acct></Stmt></BkToCstmrStmt></Document>";
  for (const s of [...parseCamt053(camt), parseCsv("", {} as CsvMapping)]) {
    expect(s.reconciled).toBe(false);
    expect(s.checks.at(-1)).toMatchObject({ name: "a check against a printed total", ok: false });
  }
  expect(kindFromName("export.csv")).toBe("unknown");
  expect(parse("csv", { pages: [], words: [] })).toBeUndefined();
});

test("a result that already fails is not also blamed on the missing total", () => {
  const r = enforce({ kind: "account", account: "", opening: 0, closing: 0, txns: [], checks: [{ name: "header found", expected: 1, actual: 0, ok: false }], reconciled: true });
  expect(r.checks.length).toBe(1);
  expect(r.reconciled).toBe(false);
});
