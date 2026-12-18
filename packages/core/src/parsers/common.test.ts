import { expect, test } from "bun:test";
import { dropOverprint, type Word } from "../pdf";
import { closeEnough, decimal, feesOf, joinThousands } from "./common";

const w = (text: string, x0: number, x1 = x0 + text.length * 4, y1 = 100): Word => ({ page: 1, text, x0, x1, y0: y1 - 8, y1 });

test("joinThousands joins a thousands gap, not a column gap", () => {
  expect(joinThousands([w("6", 332, 337), w("144.13", 340)]).map((x) => x.text)).toEqual(["6144.13"]);
  expect(joinThousands([w("6", 300, 305), w("144.13", 340)]).map((x) => x.text)).toEqual(["6", "144.13"]);
});

test("joinThousands stays linear on a long run of three-digit words", () => {
  // Regression (found by property fuzzing): each word rescanned the rest of the run, so 20 000 words took seconds.
  const line = Array.from({ length: 20_000 }, (_, i) => w("123", i * 12, i * 12 + 10));
  const t0 = performance.now();
  expect(joinThousands(line)).toHaveLength(20_000);
  expect(performance.now() - t0).toBeLessThan(1000);
});

test("joinThousands joins every group of an amount of a million or more", () => {
  expect(joinThousands([w("1", 320, 325), w("000", 328, 340), w("000.00", 343)]).map((x) => x.text)).toEqual(["1000000.00"]);
  expect(joinThousands([w("-1", 316, 325), w("234", 328, 340), w("567.89", 343)]).map((x) => x.text)).toEqual(["-1234567.89"]);
  // Whole numbers side by side are not an amount: nothing ends in decimals.
  expect(joinThousands([w("12", 320, 328), w("345", 331, 343)]).map((x) => x.text)).toEqual(["12", "345"]);
  // A group after a column gap starts a new amount.
  expect(joinThousands([w("1", 280, 285), w("000", 328, 340), w("000.00", 343)]).map((x) => x.text)).toEqual(["1", "000000.00"]);
});

test("decimal", () => {
  expect(decimal("0.542")).toBe(0.542);
  expect(decimal("9,5")).toBe(9.5);
  expect(decimal("1'234.5")).toBe(1234.5);
  expect(decimal("CHF")).toBeUndefined();
});

test("closeEnough allows only printed-precision rounding", () => {
  // 0.542 × 182.51 = 98.92, printed 99.01: units are cut to 3 places, worth up to 9 Rp. at this price.
  expect(closeEnough(0.542, 182.51, 9901)).toBe(true);
  expect(closeEnough(4.963, 179.37, 89021)).toBe(true);
  expect(closeEnough(4.963, 179.37, 89121)).toBe(false);
});

test("dropOverprint keeps one of each faked-bold glyph", () => {
  const line = [w("Z", 10), w("Z", 10.3), w("a", 15), w("a", 15.2), w("a", 25)];
  expect(dropOverprint(line).map((x) => `${x.text}@${x.x0}`)).toEqual(["Z@10", "a@15", "a@25"]);
});

test("feesOf reads commission and custody fees as positive Rappen, and nothing else", () => {
  const base = { date: "2025-03-01", gross: 10000, commission: 0, tax: 0, total: -10000 };
  expect(feesOf({ ...base, kind: "buy", isin: "XX0000000001", commission: 150, total: -10150 })).toEqual([
    { kind: "commission", date: "2025-03-01", isin: "XX0000000001", amount: 150 },
  ]);
  expect(feesOf({ ...base, kind: "buy" })).toEqual([]);
  expect(feesOf({ ...base, kind: "distribution", tax: 350 })).toEqual([]);
  expect(feesOf({ ...base, kind: "fee", gross: 468, total: -468 })).toEqual([{ kind: "custody", date: "2025-03-01", amount: 468 }]);
});
