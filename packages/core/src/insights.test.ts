import { expect, test } from "bun:test";
import { acceptInsights, chf, citesOnlyEvidence, citedNumbers, computeAggregates, percent, type MonthCategory } from "./insights";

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
  const t = (text: string, ...factIds: string[]) => ({ text, factIds });
  const r = acceptInsights(
    [
      t("Spending was CHF 2'100 this month.", "spend.total"),
      t("Spending was CHF 2100.00, mostly Housing.", "spend.total"),
      t("You spent CHF 9999.00.", "spend.total"),
      t("Spending rose 77%.", "spend.total"),
      t("Looks fine.", "spend.total"),
    ],
    facts,
  );
  expect(r.kept).toEqual(["Spending was CHF 2'100 this month.", "Spending was CHF 2100.00, mostly Housing.", "Looks fine."]);
  expect(r.discarded.length).toBe(2);
  expect(acceptInsights([t("Looks fine.", "spend.total")], []).kept).toEqual([]);
  expect(citedNumbers("CHF 1’234.50 and 3")).toEqual(["1234.50", "3"]);
});

test("a number cited against the wrong fact is discarded", () => {
  const { facts } = computeAggregates(rows, "2025-04");
  // 5000.00 is the income fact's number, not the spending total's.
  const r = acceptInsights(
    [
      { text: "Spending was CHF 5000.00.", factIds: ["spend.total"] },
      { text: "Income was CHF 5000.00.", factIds: ["income.balance"] },
      { text: "Spending was CHF 2100.00 against CHF 5000.00 income.", factIds: ["spend.total", "income.balance"] },
      { text: "Spending was CHF 2100.00.", factIds: [] },
      { text: "Spending was CHF 2100.00.", factIds: ["nope"] },
    ],
    facts,
  );
  expect(r.kept).toEqual(["Income was CHF 5000.00.", "Spending was CHF 2100.00 against CHF 5000.00 income."]);
  expect(r.discarded.length).toBe(3);
});

test("month and year digits are not evidence", () => {
  const { facts } = computeAggregates(rows, "2025-04");
  const spend = facts.filter((f) => f.id === "spend.total");
  expect(spend[0]!.numbers).toEqual(["2100.00"]);
  expect(citesOnlyEvidence("Spending in 2025-04 was CHF 2100.00.", spend)).toBe(true);
  expect(citesOnlyEvidence("Spending in 2025 was CHF 2100.00.", spend)).toBe(false);
  expect(citesOnlyEvidence("Spending was CHF 2100.00 in month 4.", spend)).toBe(false);
});
