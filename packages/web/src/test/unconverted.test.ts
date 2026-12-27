import { describe, expect, test } from "bun:test";
import { money } from "../lib/format";
import { addUp, leftOutText, missingIn } from "../lib/unconverted";

const nbsp = (s: string) => s.replace(/\u00a0/g, " ");

describe("figures in other currencies", () => {
  test("money names its currency and writes negatives alike", () => {
    expect([money(-65862), money(-1200, false, "EUR"), money(1200, false, "USD")].map(nbsp)).toEqual(["CHF -658.62", "EUR -12.00", "USD 12.00"]);
  });

  test("what is left out is added up per currency and signed like the figure beside it", () => {
    const items = [
      { currency: "EUR", amount: "-2000", count: 1 },
      { currency: "EUR", amount: "-500", count: 2 },
    ];
    expect(addUp(items)).toEqual([{ currency: "EUR", amount: "-2500", count: 3 }]);
    expect(nbsp(leftOutText(items, true))).toBe("+ EUR 25.00 without a rate (3 bookings)");
    expect(nbsp(leftOutText(items.slice(0, 1)))).toBe("\u2212 EUR 20.00 without a rate (1 booking)");
  });

  test("entries are picked by month and category kind", () => {
    const cats = [{ id: "food.groceries", kind: "expense" }, { id: "income.salary", kind: "income" }];
    const m = (month: string, category: string) => ({ month, category, currency: "EUR", amount: "1", count: 1 });
    expect(missingIn([m("2026-01", "food.groceries"), m("2026-01", "income.salary"), m("2026-02", "food.groceries")], ["2026-01"], ["expense"], cats)).toEqual([m("2026-01", "food.groceries")]);
  });
});
