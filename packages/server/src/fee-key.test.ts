import type { ParsedTrade } from "@finance/core";
import { expect, test } from "bun:test";
import { depotLists, feeKey, feeRows, resolveFees, totalFees } from "./fee-key";

const buy: ParsedTrade = {
  kind: "buy", date: "2025-01-02", isin: "XX0000000001", units: 5, price: 20, gross: 10000, commission: 150, tax: 0, total: -10150,
};
const custody: ParsedTrade = { kind: "fee", date: "2025-03-31", gross: 468, commission: 0, tax: 0, total: -468 };

test("an unreconciled document yields no fees", () => {
  expect(feeRows({ reconciled: false, trades: [buy, custody], account: "123" })).toEqual([]);
});

test("a reconciled document yields commission and custody rows in positive Rappen", () => {
  expect(feeRows({ reconciled: true, trades: [buy, custody] })).toEqual([
    { kind: "commission", date: "2025-01-02", isin: "XX0000000001", amount: 150, account: undefined, dedupeKey: "buy|2025-01-02|XX0000000001|5|-10150||commission|0", legacyKey: "buy|2025-01-02|XX0000000001|5|-10150||commission|0" },
    { kind: "custody", date: "2025-03-31", amount: 468, account: undefined, dedupeKey: "fee|2025-03-31|||-468||custody|0", legacyKey: "fee|2025-03-31|||-468||custody|0" },
  ]);
});

test("a trade without a commission yields no fee", () => {
  expect(feeRows({ reconciled: true, trades: [{ ...buy, commission: 0, total: -10000 }] })).toEqual([]);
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

test("the same fee in two depots stays apart", () => {
  const [a] = feeRows({ reconciled: true, trades: [custody], account: "111.111" });
  const [b] = feeRows({ reconciled: true, trades: [custody], account: "222.222" });
  expect(a!.account).toBe("111.111");
  expect(a!.dedupeKey).not.toBe(b!.dedupeKey);
});

test("a fee with a depot knows the key it had without one", () => {
  const [withDepot] = feeRows({ reconciled: true, trades: [custody], account: "111.111" });
  const [without] = feeRows({ reconciled: true, trades: [custody] });
  expect(withDepot!.legacyKey).toBe(without!.dedupeKey);
  expect(without!.legacyKey).toBe(without!.dedupeKey);
  expect(withDepot!.legacyKey).not.toBe(withDepot!.dedupeKey);
});

test("two identical fees inside one document never collapse", () => {
  const keys = feeRows({ reconciled: true, trades: [custody, { ...custody }, { ...custody }] }).map((f) => f.dedupeKey);
  expect(new Set(keys).size).toBe(3);
});

// Pinned limitation: without a depot number, the same fee in two files shares a key. That is the
// same document re-issued; keeping both would double count. Change this when a document id exists.
test("without a depot number the same fee from two files shares a key", () => {
  const [a] = feeRows({ reconciled: true, trades: [custody] });
  const [b] = feeRows({ reconciled: true, trades: [{ ...custody }] });
  expect(a!.dedupeKey).toBe(b!.dedupeKey);
});

test("totalFees sums integer Rappen per year and kind, newest year first", () => {
  const rows = [
    { date: "2024-12-31", kind: "custody" as const, amount: "468" },
    { date: "2025-01-02", kind: "commission" as const, amount: "150" },
    { date: "2025-03-31", kind: "custody" as const, amount: 468 },
    { date: "2025-06-30", kind: "custody" as const, amount: 469n },
    { date: "2025-02-01", kind: "commission" as const, amount: "5" },
  ];
  expect(totalFees(rows)).toEqual([
    { year: 2025, kind: "commission", amount: "155", n: 2 },
    { year: 2025, kind: "custody", amount: "937", n: 2 },
    { year: 2024, kind: "custody", amount: "468", n: 1 },
  ]);
});

test("totalFees is exact beyond 2^53 Rappen and empty for no fees", () => {
  expect(totalFees([])).toEqual([]);
  const big = "9007199254740993";
  expect(totalFees([{ date: "2025-01-01", kind: "custody", amount: big }, { date: "2025-01-02", kind: "custody", amount: "1" }])[0]!.amount).toBe("9007199254740994");
});

const trade = "buy|2025-03-14|CH0000000001|10|-100150";
const row = (account: string | null, assigned: string | null = null, isPrivate = false) => ({ account, assigned, private: isPrivate, dedupeKey: feeKey(trade, account ?? undefined, "commission", 0) });
const resolved = (...rows: ReturnType<typeof row>[]) => resolveFees(rows).map((r) => [r.countedUnder, r.possibleDuplicate]);

test("a fee without a depot is left out only when a member assigned it to its twin's depot; else it is only flagged", () => {
  expect(resolved(row(null))).toEqual([[null, null]]);
  expect(resolved(row("123.456"), row(null))).toEqual([[null, null], [null, "123.456"]]);
  expect(resolved(row("123.456"), row(null, "123456"))).toEqual([[null, null], ["123.456", null]]);
  expect(resolved(row("123.456"), row(null, "999"))).toEqual([[null, null], [null, null]]);
  expect(resolved(row("1"), row("2"))).toEqual([[null, null], [null, null]]);
});

test("one depot written two ways has one label, the printed one", () => {
  expect(resolveFees([row(null, "123456"), row("123.456")]).map((r) => r.depot)).toEqual(["123.456", "123.456"]);
  expect(depotLists(resolveFees([row(null, "123456"), row("123.456")])).depots).toEqual(["123.456"]);
  expect(depotLists(resolveFees([row(null, "7-8"), row(null, "78")])).depots).toEqual(["7-8"]);
});

test("depots known only from private rows are not among those offered for shared fees", () => {
  expect(depotLists(resolveFees([row("111", null, true), row(null, "222"), row("333")]))).toEqual({ depots: ["111", "222", "333"], sharedDepots: ["222", "333"] });
});

test("totalFees rejects a fractional amount instead of rounding it", () => {
  expect(() => totalFees([{ date: "2025-01-01", kind: "custody", amount: "4.68" }])).toThrow();
});
