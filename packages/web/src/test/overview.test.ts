import { describe, expect, test } from "bun:test";
import { monthSummary } from "../lib/overview";
import { againstUsual, change, incomeParts, ledger, type Cat, type SpendRow } from "../lib/usual";

const cats: Cat[] = [
  { id: "housing", name: "Housing", kind: "expense" },
  { id: "housing.rent", name: "Rent", kind: "expense", parent: "housing" },
  { id: "food", name: "Food", kind: "expense" },
  { id: "food.groceries", name: "Groceries", kind: "expense", parent: "food" },
  { id: "income", name: "Income", kind: "income" },
  { id: "income.salary", name: "Salary", kind: "income", parent: "income" },
];
const row = (month: string, category: string, amount: number): SpendRow => ({ month, category, amount: String(amount), n: 1 });
const have = ["2026-09", "2026-10", "2026-11", "2026-12"];
const counts = { all: 2, expense: 1, income: 1, groups: { food: 7 } };
const rows = ["2026-09", "2026-10", "2026-11"].flatMap((m) => [row(m, "housing.rent", -200000), row(m, "food.groceries", -31000)]);
rows.push(row("2026-12", "housing.rent", -200000), row("2026-12", "food.groceries", -20000), row("2026-12", "income.salary", 500000));

describe("overview", () => {
  test("pro-rates the current month by days, but not rent", () => {
    const s = monthSummary(rows, cats, "2026-12", "2026-12-10", have, counts);
    // 31000 * 10 / 31 days = 10000, rent in full.
    expect([s.partial, s.spent, s.usual, change(s.spent, s.usual)]).toEqual([true, 220000, 210000, 5]);
    expect(s.movers.map((g) => g.id)).toEqual(["food"]);
  });

  test("shows the figures of the Insights page", () => {
    const s = monthSummary(rows, cats, "2026-12", "2026-12-10", have, counts);
    const l = ledger(rows, cats);
    expect(s.ring).toEqual(incomeParts(l, "2026-12"));
    const usual = againstUsual(l, cats, "2026-12", ["2026-09", "2026-10", "2026-11"], { day: 10, days: 31 });
    expect(s.groups.map((g) => [g.id, g.usual])).toEqual(usual.map((g) => [g.id, g.usual]));
    expect([s.bookings, s.groups.find((g) => g.id === "food")!.n]).toEqual([2, 7]);
  });

  test("a complete month compares whole months, and none is no baseline", () => {
    expect(monthSummary(rows, cats, "2026-12", "2027-01-05", have, counts).usual).toBe(231000);
    expect(monthSummary(rows, cats, "2026-12", "2026-12-10", ["2026-12"], counts).usual).toBeNull();
    expect(change(100, null)).toBeNull();
  });
});

describe("refunds larger than spending", () => {
  // Food got back CHF 900 more than it spent in each of the three months before December.
  const refunded = [
    ...["2026-09", "2026-10", "2026-11"].flatMap((m) => [row(m, "housing.rent", -200000), row(m, "food.groceries", 90000)]),
    row("2026-12", "housing.rent", -200000),
    row("2026-12", "food.groceries", -60000),
  ];
  const group = (rows: SpendRow[], id: string) => monthSummary(rows, cats, "2026-12", "2027-01-05", have, counts).groups.find((g) => g.id === id)!;

  test("there is no negative usual spending, and no figure compared with one", () => {
    const food = group(refunded, "food");
    expect([food.usual, food.refunded, change(food.spent, food.usual)]).toEqual([null, true, null]);
    const s = monthSummary(refunded, cats, "2026-12", "2027-01-05", have, counts);
    expect(s.movers.map((g) => g.id)).toEqual([]);
  });

  test("the usual total still nets the refunds, and is none when they outweigh all spending", () => {
    // 200000 rent - 90000 back.
    expect(monthSummary(refunded, cats, "2026-12", "2027-01-05", have, counts).usual).toBe(110000);
    const more = refunded.map((r) => (r.amount === "90000" ? { ...r, amount: "300000" } : r));
    const s = monthSummary(more, cats, "2026-12", "2027-01-05", have, counts);
    expect([s.usual, s.refunded]).toEqual([null, true]);
  });

  test("a group that got more back this month is not ranked as a mover", () => {
    const back = [...["2026-09", "2026-10", "2026-11"].map((m) => row(m, "food.groceries", -30000)), row("2026-12", "food.groceries", 50000)];
    expect(monthSummary(back, cats, "2026-12", "2027-01-05", have, counts).movers).toEqual([]);
  });
});

test("the largest share is taken of the spending before refunds, so it stays within 100 %", () => {
  const s = monthSummary([row("2026-12", "food.groceries", -10000), row("2026-12", "finance.taxes", 6000)], [...cats, { id: "finance", name: "Fees & taxes", kind: "expense" }, { id: "finance.taxes", name: "Taxes", kind: "expense", parent: "finance" }], "2026-12", "2027-01-05", ["2026-12"], counts);
  expect(s.spent).toBe(4000);
  expect(s.largest!.share).toBe(100);
});
