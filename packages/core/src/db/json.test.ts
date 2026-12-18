import { expect, test } from "bun:test";
import { bigintsToStrings } from "./json";

test("bigint money becomes a decimal string, everything else is untouched", () => {
  const when = new Date("2026-01-01T00:00:00Z");
  const out = bigintsToStrings({ amount: 12345678901234567n, rows: [{ n: 5n, d: when, s: "x", z: null, f: 1.5 }], nested: { b: -1n } });
  expect(out).toEqual({ amount: "12345678901234567", rows: [{ n: "5", d: when, s: "x", z: null, f: 1.5 }], nested: { b: "-1" } });
  expect(JSON.stringify(out)).toContain('"12345678901234567"');
});
