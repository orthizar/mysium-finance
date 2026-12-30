import { expect, test } from "bun:test";
import { byDepot, byYear, type Fee } from "../lib/fees";

const fee = (o: Partial<Fee>): Fee => ({ id: "f", date: "2025-03-14", kind: "commission", isin: null, account: null, assigned: null, depot: o.account ?? o.assigned ?? null, amount: "150", currency: "CHF", amountChf: "150", private: false, countedUnder: null, possibleDuplicate: null, ...o });

test("years are newest first and summed exactly beyond 2^53", () => {
  expect(
    byYear([
      { year: 2024, kind: "custody", amount: "2000", n: 1 },
      { year: 2025, kind: "commission", amount: "9007199254740993", n: 1 },
      { year: 2025, kind: "custody", amount: "1", n: 1 },
    ]),
  ).toEqual([
    { year: 2025, commission: "9007199254740993", custody: "1", total: "9007199254740994" },
    { year: 2024, commission: "0", custody: "2000", total: "2000" },
  ]);
});

test("depot totals use the printed or chosen depot, skip uncounted rows, and list 'none' last", () => {
  expect(byDepot([fee({}), fee({ account: "2" }), fee({ assigned: "1" }), fee({ assigned: "2.0", depot: "2" }), fee({ countedUnder: "2" })])).toEqual([
    { depot: "1", total: "150" },
    { depot: "2", total: "300" },
    { depot: null, total: "150" },
  ]);
});
