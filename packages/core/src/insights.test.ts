import { expect, test } from "bun:test";
import { acceptInsights, chf, citedNumbers, computeAggregates, percent, type MonthCategory } from "./insights";

const rows: MonthCategory[] = [
  { month: "2025-01", category: "food.groceries", amount: -40000 },
  { month: "2025-02", category: "food.groceries", amount: -42000 },
  { month: "2025-03", category: "food.groceries", amount: -38000 },
  { month: "2025-04", category: "food.groceries", amount: -60000 },
  { month: "2025-04", category: "housing.rent", amount: -150000 },
  { month: "2025-03", category: "housing.rent", amount: -150000 },
  { month: "2025-04", category: "income.salary", amount: 500000 },
  { month: "2025-04", category: "transfer.own", amount: -100000 },
];

test("chf and percent use integers", () => {
  expect(chf(123450)).toBe("1234.50");
  expect(chf(5)).toBe("0.05");
  expect(percent(1, 3)).toBe(33);
  expect(percent(1, 2)).toBe(50);
  expect(percent(1, 0)).toBe(0);
});

test("aggregates exclude transfers and compare with the baseline", () => {
  const a = computeAggregates(rows, "2025-04");
  const by = Object.fromEntries(a.facts.map((f) => [f.id, f]));
  expect(by["spend.total"]!.numbers[0]).toBe("2100.00");
  expect(by["category.top.1"]!.statement).toContain("Housing");
  expect(by["category.change.food"]!.numbers[0]).toBe("600.00");
  expect(by["income.balance"]!.numbers).toEqual(["5000.00", "2900.00"]);
});

test("empty month yields no facts", () => {
  expect(computeAggregates(rows, "2026-01").facts).toEqual([]);
  expect(() => computeAggregates(rows, "2025-13")).toThrow();
});

test("insights citing numbers outside the evidence are discarded", () => {
  const { facts } = computeAggregates(rows, "2025-04");
  const r = acceptInsights(
    ["Spending was CHF 2'100 this month.", "Spending was CHF 2100.00, mostly Housing.", "You spent CHF 9999.00.", "Spending rose 77%.", "Looks fine."],
    facts,
  );
  expect(r.kept).toEqual(["Spending was CHF 2'100 this month.", "Spending was CHF 2100.00, mostly Housing.", "Looks fine."]);
  expect(r.discarded.length).toBe(2);
  expect(acceptInsights(["Looks fine."], []).kept).toEqual([]);
  expect(citedNumbers("CHF 1’234.50 and 3")).toEqual(["1234.50", "3"]);
});
