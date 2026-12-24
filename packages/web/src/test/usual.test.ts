import { describe, expect, test } from "bun:test";
import type { Category } from "../lib/categories";
import { against, baseMonths, monthSummary, type SpendRow } from "../lib/usual";

const cats: Category[] = [
  { id: "housing", name: "Housing", kind: "expense" },
  { id: "housing.rent", name: "Rent", kind: "expense", parent: "housing" },
  { id: "food", name: "Food", kind: "expense" },
  { id: "food.groceries", name: "Groceries", kind: "expense", parent: "food" },
  { id: "income", name: "Income", kind: "income" },
  { id: "income.salary", name: "Salary", kind: "income", parent: "income" },
];
const row = (month: string, category: string, amount: number): SpendRow => ({ month, category, amount: String(amount), n: 1 });
const have = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];

describe("usual", () => {
  test("rests on the three previous complete months, else the following ones", () => {
    expect(baseMonths("2026-11", "2026-12-17", have)).toEqual(["2026-08", "2026-09", "2026-10"]);
    expect(baseMonths("2026-07", "2026-12-17", have)).toEqual(["2026-08", "2026-09", "2026-10"]);
    // The current month is never part of it.
    expect(baseMonths("2026-10", "2026-10-02", have.slice(0, 5))).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(baseMonths("2026-07", "2026-09-01", ["2026-06", "2026-07", "2026-08"])).toEqual(["2026-08"]);
    expect(baseMonths("2026-06", "2026-06-10", ["2026-06"])).toEqual([]);
  });

  const rows = ["2026-09", "2026-10", "2026-11"].flatMap((m) => [row(m, "housing.rent", -200000), row(m, "food.groceries", -31000)]);
  rows.push(row("2026-12", "housing.rent", -200000), row("2026-12", "food.groceries", -20000), row("2026-12", "income.salary", 500000));

  test("pro-rates the current month by days, but not rent", () => {
    const s = monthSummary(rows, cats, "2026-12", "2026-12-10", have);
    expect(s.partial).toBe(true);
    expect(s.spent).toBe(220000);
    // 31000 * 10 / 31 days = 10000, rent in full.
    expect(s.usual).toBe(210000);
    expect(s.movers.map((g) => g.id)).toEqual(["food"]);
    expect(against(s.spent, s.usual)).toBe(5);
    expect(s.parts.map((p) => p.amount)).toEqual([200000, 20000, 0, 280000]);
    expect(s.parts.reduce((a, p) => a + p.amount, 0)).toBe(s.income);
  });

  test("a complete month compares whole months, and none is no baseline", () => {
    expect(monthSummary(rows, cats, "2026-12", "2027-01-05", have).usual).toBe(231000);
    expect(monthSummary(rows, cats, "2026-12", "2026-12-10", ["2026-12"]).usual).toBeNull();
    expect(against(100, null)).toBeNull();
  });

  test("ring parts add up to the income also when refunds push one below zero", () => {
    const leisure: Category[] = [...cats, { id: "leisure", name: "Leisure", kind: "expense" }, { id: "leisure.travel", name: "Travel", kind: "expense", parent: "leisure" }];
    const at = (rent: number, food: number, travel: number) =>
      monthSummary([row("2026-11", "housing.rent", rent), row("2026-11", "food.groceries", food), row("2026-11", "leisure.travel", travel), row("2026-11", "income.salary", 100000)], leisure, "2026-11", "2026-12-10", have).parts.map((p) => p.amount);
    expect(at(-40000, -10000, 15000)).toEqual([25000, 10000, 0, 65000]);
    expect(at(-40000, 5000, -10000)).toEqual([35000, 0, 10000, 55000]);
    expect(at(10000, 0, 0)).toEqual([0, 0, 0, 100000]);
  });

  test("counts bookings as the server does, once each", () => {
    const s = monthSummary(rows, cats, "2026-12", "2026-12-10", have, { total: 2, groups: { food: 7 } });
    expect([s.bookings, s.groups.find((g) => g.id === "food")!.n]).toEqual([2, 7]);
  });
});
