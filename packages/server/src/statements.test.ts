import { check } from "@finance/core";
import { expect, test } from "bun:test";
import { coverage, labelChecks, overlaps } from "./statements";

const jan = { start: "2025-01-01", end: "2025-01-31" };

test("periods overlap inclusively; adjacent months do not", () => {
  expect(overlaps(jan, { start: "2025-01-31", end: "2025-01-31" })).toBe(true);
  expect(overlaps(jan, { start: "2025-01-10", end: "2025-02-10" })).toBe(true);
  expect(overlaps(jan, { start: "2025-02-01", end: "2025-02-28" })).toBe(false);
  expect(overlaps(jan, { start: "2024-12-01", end: "2024-12-31" })).toBe(false);
});

test("a missing bound is open, so an undated statement is never booked twice", () => {
  expect(overlaps({}, jan)).toBe(true);
  expect(overlaps({ start: "2025-01-20" }, jan)).toBe(true);
  expect(overlaps({ end: "2024-12-31" }, jan)).toBe(false);
});

const pdfJan = { ...jan, kind: "rep" };
const camtJan = { ...jan, kind: "camt053" };

test("a camt.053 for a month already booked from its PDF statement stays evidence", () => {
  const c = coverage({ ...jan, kind: "camt053" }, [pdfJan]);
  expect(c.ok).toBe(false);
  expect(c.actual).toBe(1);
  // A daily camt.053 inside the month is covered too.
  expect(coverage({ start: "2025-01-15", end: "2025-01-15", kind: "camt053" }, [pdfJan]).ok).toBe(false);
  // The next month books.
  expect(coverage({ start: "2025-02-01", end: "2025-02-28", kind: "camt053" }, [pdfJan, { start: "2024-12-01", end: "2024-12-31", kind: "rep" }]).ok).toBe(true);
  expect(coverage({ ...jan, kind: "camt053" }, []).ok).toBe(true);
});

test("a PDF statement for a month already booked from a camt.053 stays evidence", () => {
  expect(coverage({ ...jan, kind: "rep" }, [camtJan]).ok).toBe(false);
});

test("PDF against PDF is left to the dedupe key, as before camt.053", () => {
  // Overlapping PDF periods (a re-upload, an overlapping export) still ingest.
  expect(coverage({ ...jan, kind: "rep" }, [pdfJan]).ok).toBe(true);
});

test("check names of several statements are unique, even for one IBAN and period", () => {
  const s = { account: "CH9300762011623852957", periodStart: "2025-01-01", periodEnd: "2025-01-31" };
  const names = labelChecks([s, s], [[check("a", 1, 1, "count")], [check("a", 1, 1, "count")]]).map((c) => c.name);
  expect(new Set(names).size).toBe(2);
  expect(names[1]).toBe("statement 2 (CH9300762011623852957, 2025-01-01 to 2025-01-31): a");
  // One statement keeps its plain names.
  expect(labelChecks([s], [[check("a", 1, 1, "count")]]).map((c) => c.name)).toEqual(["a"]);
});

test("consecutive camt.053 files that share the boundary day and chain their balances are not an overlap", () => {
  const jan = { start: "2025-01-01", end: "2025-01-31", opening: 100000, closing: 80525, kind: "camt053" };
  const feb = { start: "2025-01-31", end: "2025-02-28", opening: 80525, closing: 90000, kind: "camt053" };
  expect(coverage(feb, [jan]).ok).toBe(true);
  expect(coverage(jan, [feb]).ok).toBe(true);
});

test("every pair of sources, in either order: only PDF against PDF is left to the dedupe key", () => {
  const kinds = ["camt053", "csv", "rep"];
  for (const a of kinds) {
    for (const b of kinds) {
      const blocked = !(a === "rep" && b === "rep");
      expect(coverage({ ...jan, kind: a }, [{ ...jan, kind: b }]).ok).toBe(!blocked);
    }
  }
});

test("adjacent months with chained balances are no overlap for a CSV either, other sources too", () => {
  const prev = { start: "2025-01-01", end: "2025-01-31", opening: 100000, closing: 80525 };
  const next = { start: "2025-01-31", end: "2025-02-28", opening: 80525, closing: 90000 };
  for (const [a, b] of [["csv", "rep"], ["rep", "csv"], ["csv", "csv"], ["csv", "camt053"]] as const) {
    expect(coverage({ ...next, kind: a }, [{ ...prev, kind: b }]).ok).toBe(true);
    expect(coverage({ ...next, opening: 1, kind: a }, [{ ...prev, kind: b }]).ok).toBe(false);
  }
});

test("a shared boundary day without chaining balances, or a wider overlap, stays an overlap", () => {
  const jan = { start: "2025-01-01", end: "2025-01-31", opening: 100000, closing: 80525, kind: "camt053" };
  // Same boundary day but the opening differs from the previous closing: entries may be in both.
  expect(coverage({ start: "2025-01-31", end: "2025-02-28", opening: 70000, closing: 90000, kind: "camt053" }, [jan]).ok).toBe(false);
  // A genuine overlap, even with matching balances at its ends.
  expect(coverage({ start: "2025-01-15", end: "2025-02-15", opening: 80525, closing: 90000, kind: "camt053" }, [jan]).ok).toBe(false);
  // The same file again.
  expect(coverage(jan, [jan]).ok).toBe(false);
  // Without balances nothing is assumed.
  expect(coverage({ start: "2025-01-31", end: "2025-02-28", kind: "camt053" }, [{ start: "2025-01-01", end: "2025-01-31", kind: "camt053" }]).ok).toBe(false);
});

test("a Yuh overview and a monthly statement of the same days never both book", () => {
  const year = { start: "2025-01-01", end: "2025-12-31", kind: "yuh" };
  const month = { start: "2025-03-01", end: "2025-03-31", kind: "yuh" };
  expect(coverage(month, [year]).ok).toBe(false);
  expect(coverage(year, [month]).ok).toBe(false);
  expect(coverage({ start: "2025-04-01", end: "2025-04-30", kind: "yuh" }, [month]).ok).toBe(true);
});

test("Yuh periods include both end days, so a shared day is an overlap even when the balances chain", () => {
  const first = { start: "2025-01-01", end: "2025-01-31", opening: 100000, closing: 80525, kind: "yuh" };
  const next = { start: "2025-01-31", end: "2025-02-28", opening: 80525, closing: 90000, kind: "yuh" };
  expect(coverage(next, [first]).ok).toBe(false);
  expect(coverage(first, [next]).ok).toBe(false);
  expect(coverage({ ...next, kind: "camt053" }, [first]).ok).toBe(false);
});
