import { describe, expect, test } from "bun:test";
import { money } from "../lib/format";

describe("money", () => {
  test("a negative amount keeps the space after CHF", () => {
    expect(money(-65862)).toBe("CHF -658.62");
    expect(money("-65862")).toBe("CHF -658.62");
  });
  test("negative and positive differ by the sign alone, grouped thousands included", () => {
    for (const v of [1, 99, 65862, 123456789]) {
      expect(money(-v).replace("-", "")).toBe(money(v));
      expect(money(-v, true).replace("-", "")).toBe(money(v, true));
    }
  });
  test("zero has no sign, not even when whole francs round to it", () => {
    expect(money(-0)).toBe(money(0));
    expect(money(-20, true)).toBe(money(0, true));
    expect(money(null)).toBe(money(0));
  });
});
