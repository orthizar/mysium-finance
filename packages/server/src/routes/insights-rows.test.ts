import { expect, test } from "bun:test";
import { computeAggregates } from "@finance/core";
import { insightsWindow, lastCompleteMonth, toMonthCategories } from "./insights-rows";

test("the default month is the last complete one", () => {
  expect(lastCompleteMonth(new Date("2026-12-17T10:00:00Z"))).toBe("2026-11");
  expect(lastCompleteMonth(new Date("2027-01-01T00:00:00Z"))).toBe("2026-12");
  expect(lastCompleteMonth(new Date("2026-03-31T23:59:59Z"))).toBe("2026-02");
});

test("the query window starts three months before the month", () => {
  expect(insightsWindow("2026-11")).toBe("2026-08");
  expect(insightsWindow("2026-02")).toBe("2025-11");
  expect(insightsWindow("2026-01")).toBe("2025-10");
});

test("bigint strings become integer Rappen, anything else throws", () => {
  const rows = [
    { month: "2026-11", category: "food.groceries", amount: "-12345" },
    { month: "2026-11", category: "income.salary", amount: 500000n },
  ];
  expect(toMonthCategories(rows)).toEqual([
    { month: "2026-11", category: "food.groceries", amount: -12345 },
    { month: "2026-11", category: "income.salary", amount: 500000 },
  ]);
  expect(() => toMonthCategories([{ month: "2026-11", category: "x", amount: "1.5" }])).toThrow();
  expect(() => toMonthCategories([{ month: "2026-11", category: "x", amount: null }])).toThrow();
  const a = computeAggregates(toMonthCategories(rows), "2026-11");
  expect(a.facts[0]!.numbers).toEqual(["123.45"]);
});
