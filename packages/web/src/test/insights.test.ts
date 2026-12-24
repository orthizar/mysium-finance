import { describe, expect, test } from "bun:test";
import { monotonePath, short, ticks } from "../lib/chart";
import { money } from "../lib/format";
import { againstUsual, balanceSeries, change, factsWithEvidence, incomeParts, ledger, readable, savingsRate, usualMonths, yearLines, type Cat, type SpendRow } from "../lib/insights";

const cats: Cat[] = [
  { id: "housing", name: "Housing", kind: "expense" },
  { id: "housing.rent", name: "Rent", kind: "expense", parent: "housing" },
  { id: "food", name: "Food", kind: "expense" },
  { id: "food.groceries", name: "Groceries", kind: "expense", parent: "food" },
  { id: "income", name: "Income", kind: "income" },
  { id: "income.salary", name: "Salary", kind: "income", parent: "income" },
];
const row = (month: string, category: string, amount: number, n = 1): SpendRow => ({ month, category, amount: String(amount), n });
const rows = [
  ...["2026-08", "2026-09", "2026-10"].flatMap((m) => [row(m, "housing.rent", -200000), row(m, "food.groceries", -60000), row(m, "income.salary", 600000)]),
  row("2026-11", "housing.rent", -200000),
  row("2026-11", "food.groceries", -90000, 7),
  row("2026-11", "income.salary", 600000),
];
const have = new Set(["2026-08", "2026-09", "2026-10", "2026-11"]);
const l = ledger(rows, cats);

describe("usual", () => {
  test("the three months before", () => expect(usualMonths("2026-11", have, "2026-11")).toEqual(["2026-08", "2026-09", "2026-10"]));
  test("the following three when fewer exist", () => expect(usualMonths("2026-08", have, "2026-11")).toEqual(["2026-09", "2026-10", "2026-11"]));
  test("whatever exists before when nothing follows", () => expect(usualMonths("2026-09", new Set(["2026-08", "2026-09"]), "2026-11")).toEqual(["2026-08"]));
  test("biggest difference first, percent in whole numbers", () => {
    const [food, housing] = againstUsual(l, cats, "2026-11", ["2026-08", "2026-09", "2026-10"]);
    expect([food!.id, food!.usual, change(food!.spent, food!.usual)]).toEqual(["food", 60000, 50]);
    expect([housing!.usual, change(housing!.spent, housing!.usual)]).toEqual([200000, 0]);
  });
  test("the current month pro-rates everything but fixed costs", () => {
    const groups = againstUsual(l, cats, "2026-11", ["2026-10"], { day: 15, days: 30 });
    expect(groups.map((g) => [g.id, g.usual]).sort()).toEqual([["food", 30000], ["housing", 200000]]);
  });
});

test("income parts sum to the income", () => {
  const p = incomeParts(l, "2026-11");
  expect(p.parts).toEqual([{ label: "Fixed costs", amount: 200000 }, { label: "Everyday", amount: 90000 }, { label: "Saved", amount: 310000 }]);
  expect(p.total).toBe(p.income);
  expect(savingsRate(p.income, p.spending)).toBe(52);
  expect(savingsRate(0, 100)).toBeNull();
  expect(savingsRate(100, 150)).toBe(-50);
});

test("a month without documents is a gap, not zero", () => {
  const y = yearLines(l, "2026-09", have);
  expect(y.months.length).toBe(9);
  expect(y.current.slice(6)).toEqual([null, 260000, 260000]);
  expect(y.previous.every((v) => v === null)).toBeTrue();
});

test("balance needs every account in the month, unless one was closed at zero", () => {
  const b = (account: string, period_end: string, closing: number) => ({ account, period_end, closing: String(closing) });
  const series = balanceSeries([b("a", "2026-09-30", 100), b("a", "2026-10-31", 200), b("a", "2026-11-30", 300), b("b", "2026-09-30", 0), b("c", "2026-10-31", 50)], "2026-11");
  expect(series.slice(-4).map((p) => p.value)).toEqual([null, 100, 250, null]);
});

test("facts read like the rest of the app and cite their bookings", () => {
  expect(readable("Spending in 2026-11 was CHF 2900.00.")).toBe(`Spending in November 2026 was ${money(290000)}.`);
  const facts = [
    { id: "spend.total", statement: "Spending in 2026-11 was CHF 2900.00.", numbers: [] },
    { id: "spend.vs-baseline", statement: "Spending was CHF 300.00 (12%) above the mean.", numbers: [] },
    { id: "category.top.1", statement: "Housing was CHF 2000.00, 69% of spending.", numbers: [] },
    { id: "category.change.food", statement: "Food was CHF 900.00, 50% above its mean of CHF 600.00.", numbers: [] },
    { id: "income.balance", statement: "Income was CHF 6000.00; kept CHF 3100.00.", numbers: [] },
  ];
  const got = factsWithEvidence(facts, rows, cats, "2026-11", "2026-12-24");
  expect(got.map((f) => [f.id, f.bookings, f.href])).toEqual([
    ["spend.vs-baseline", 8, "/transactions"],
    ["category.change.food", 7, "/transactions?category=food"],
    ["income.balance", 9, "/transactions"],
    ["category.top.1", 1, "/transactions?category=housing"],
  ]);
  expect(factsWithEvidence(facts, rows, cats, "2026-11", "2026-11-10").map((f) => f.id)).toEqual(["spend.total", "income.balance", "category.top.1"]);
});

test("ticks are round and cover the data; the curve stays within it", () => {
  expect(ticks(0, 5082_00)).toEqual([0, 2000_00, 4000_00, 6000_00]);
  expect(ticks(500, 500).length).toBeGreaterThan(1);
  expect(short(1_600_000)).toBe("16k");
  expect(short(95_000)).toBe("950");
  const points: [number, number][] = [[0, 100], [10, 100], [20, 0], [30, 0], [40, 5]];
  const ys = [...monotonePath(points).matchAll(/,(-?[\d.]+)/g)].map((m) => Number(m[1]));
  expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...ys)).toBeLessThanOrEqual(100);
});
