import { describe, expect, test } from "bun:test";
import { monotonePath, short, ticks } from "../lib/chart";
import { money } from "../lib/format";
import { balanceSeries, factsWithEvidence, readable, yearLines } from "../lib/insights";
import { againstUsual, change, incomeParts, ledger, savingsRate, usualMonths, type Cat, type SpendRow } from "../lib/usual";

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

test("net refunds are shown apart and the parts still sum to the income", () => {
  const p = incomeParts(ledger([row("2026-11", "income.salary", 600000), row("2026-11", "housing.rent", -200000), row("2026-11", "food.groceries", 5000)], cats), "2026-11");
  expect(p.total).toBe(600000);
  expect(p.parts.reduce((a, x) => a + x.amount, 0)).toBe(600000);
  expect(p.parts.at(-1)).toEqual({ label: "Saved", amount: 400000 });
  expect(p.refunds).toEqual([{ label: "Everyday", amount: 5000 }]);
  expect(p.over).toBeFalse();
});

test("a month without documents is a gap, not zero", () => {
  const y = yearLines(l, "2026-09", have);
  expect(y.months.length).toBe(9);
  expect(y.current.slice(6)).toEqual([null, 260000, 260000]);
  expect(y.previous.every((v) => v === null)).toBeTrue();
});

const balance = (account: string, period_end: string, closing: number, chf: string | null = String(closing)) => ({ account, period_end, closing: String(closing), chf });

test("the balance line never jumps when an account's first statement appears", () => {
  const { series } = balanceSeries([balance("a", "2026-09-30", 100), balance("a", "2026-10-31", 200), balance("a", "2026-11-30", 300), balance("b", "2026-10-31", 5000), balance("b", "2026-11-30", 5000)], "2026-11");
  expect(series.slice(-3).map((p) => p.value)).toEqual([null, 5200, 5300]);
});

test("a mid-month closing is not a month-end balance; an account closed at zero stays at zero", () => {
  const { series } = balanceSeries([balance("a", "2026-09-30", 100), balance("a", "2026-10-30", 200), balance("a", "2026-11-30", 300), balance("b", "2026-09-15", 0)], "2026-11");
  expect(series.slice(-3).map((p) => p.value)).toEqual([100, null, 300]);
});

test("an account with a month-end that has no rate is left out of every month, and named", () => {
  const { series, leftOut } = balanceSeries([balance("a", "2026-10-31", 100), balance("a", "2026-11-30", 300), balance("e", "2026-10-31", 900, "800"), balance("e", "2026-11-30", 900, null)], "2026-11");
  expect([series.slice(-2).map((p) => p.value), leftOut]).toEqual([[100, 300], ["e"]]);
});

test("facts compare with the same months as the panel and cite each booking once", () => {
  expect(readable("Spending in 2026-11 was CHF 2900.00.")).toBe(`Spending in November 2026 was ${money(290000)}.`);
  const facts = [
    { id: "spend.total", statement: "Spending in 2026-11 was CHF 2900.00.", numbers: [] },
    { id: "spend.vs-baseline", statement: "Spending was CHF 1.00 (1%) above a mean from other months.", numbers: [] },
    { id: "category.top.1", statement: "Housing was CHF 2000.00, 69% of spending.", numbers: [] },
    { id: "category.top.2", statement: "Food was CHF 900.00, 31% of spending.", numbers: [] },
    { id: "category.change.housing", statement: "Housing was CHF 2000.00, 9% above its mean of CHF 1.00.", numbers: [] },
    { id: "income.balance", statement: "Income was CHF 6000.00; kept CHF 3100.00.", numbers: [] },
  ];
  // One receipt-split booking sits in both groups: seven bookings, not eight.
  const counts = { all: 8, expense: 7, income: 1, groups: { housing: 1, food: 7 } };
  const baseline = ["2026-08", "2026-09", "2026-10"];
  const got = factsWithEvidence(facts, againstUsual(l, cats, "2026-11", baseline), baseline, counts, "2026-11", "2026-12-24");
  expect(got.map((f) => [f.id, f.bookings, f.href])).toEqual([
    ["spend.vs-baseline", 7, "/transactions"],
    ["category.change.food", 7, "/transactions?category=food"],
    ["income.balance", 8, "/transactions"],
    ["category.top.1", 1, "/transactions?category=housing"],
  ]);
  expect(got[0]!.statement).toBe(`Spending was ${money(30000)} (12%) above the average of August 2026, September 2026 and October 2026.`);
  expect(got[1]!.statement).toBe(`Food was ${money(90000)}, 50% above its usual ${money(60000)}.`);
  const part = { day: 10, days: 30 };
  const soFar = factsWithEvidence(facts, againstUsual(l, cats, "2026-11", baseline, part), baseline, counts, "2026-11", "2026-11-10");
  expect(soFar[0]!.statement).toContain("Spending so far was");
  expect(soFar[0]!.statement).toContain("pro rata");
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
