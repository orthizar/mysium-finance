import { expect, test } from "bun:test";
import { feeKey } from "./fee-key";

test("the same document in two files yields the same fee key", () => {
  expect(feeKey("123", "buy|2025-01-02|CH0001|5|1000", "commission")).toBe(feeKey("123", "buy|2025-01-02|CH0001|5|1000", "commission"));
});

test("different accounts or kinds stay apart", () => {
  const k = "buy|2025-01-02|CH0001|5|1000";
  expect(feeKey("123", k, "commission")).not.toBe(feeKey("456", k, "commission"));
  expect(feeKey("123", k, "commission")).not.toBe(feeKey("123", k, "tax"));
});
