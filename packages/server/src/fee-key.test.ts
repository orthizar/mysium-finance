import type { ParsedTrade } from "@finance/core";
import { expect, test } from "bun:test";
import { feeRows } from "./fee-key";

const buy: ParsedTrade = {
  kind: "buy", date: "2025-01-02", isin: "XX0000000001", units: 5, price: 20, gross: 10000, commission: 150, tax: 0, total: -10150,
};
const custody: ParsedTrade = { kind: "fee", date: "2025-03-31", gross: 468, commission: 0, tax: 0, total: -468 };

test("an unreconciled document yields no fees", () => {
  expect(feeRows({ reconciled: false, trades: [buy, custody] })).toEqual([]);
});

test("a reconciled document yields commission and custody rows in positive Rappen", () => {
  expect(feeRows({ reconciled: true, trades: [buy, custody] })).toEqual([
    { kind: "commission", date: "2025-01-02", isin: "XX0000000001", amount: 150, dedupeKey: "buy|2025-01-02|XX0000000001|5|-10150|commission" },
    { kind: "custody", date: "2025-03-31", amount: 468, dedupeKey: "fee|2025-03-31|||-468|custody" },
  ]);
});

test("the same document parsed from two files yields equal keys", () => {
  const a = feeRows({ reconciled: true, trades: [buy] });
  const b = feeRows({ reconciled: true, trades: [{ ...buy, name: "renamed", box: undefined }] });
  expect(a.map((f) => f.dedupeKey)).toEqual(b.map((f) => f.dedupeKey));
});

test("different trades on the same day stay apart", () => {
  const [a] = feeRows({ reconciled: true, trades: [buy] });
  const [b] = feeRows({ reconciled: true, trades: [{ ...buy, units: 6, total: -12150 }] });
  expect(a!.dedupeKey).not.toBe(b!.dedupeKey);
});

// Pinned limitation: fund documents carry no readable depot number, so two depots
// (or savings plans) with an identical trade on the same day collapse to one fee,
// as their trades already do. Change this test when the depot number is extracted.
test("identical trades in two depots share a key", () => {
  const [a] = feeRows({ reconciled: true, trades: [custody] });
  const [b] = feeRows({ reconciled: true, trades: [{ ...custody }] });
  expect(a!.dedupeKey).toBe(b!.dedupeKey);
});
