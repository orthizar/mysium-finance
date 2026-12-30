import { expect, test } from "bun:test";
import { contradictions, matchLines, type Doc, type Known, type Line } from "./reconcile";

const doc = (over: Partial<Doc> = {}): Doc => ({ file: "new", kind: "rep", start: "2025-01-01", end: "2025-01-31", opening: 1000, closing: 0, ...over });
const stored = (over: Partial<Doc> = {}) => doc({ file: "old", ...over });
const known = (id: string, date: string, amount: number, text = id, shownBy = ["old"]): Known => ({ id, date, amount, text, shownBy, fileId: shownBy[0]! });
const line = (date: string, amount: number, text = "x"): Line => ({ date, amount, text });
const base = (l: Line | Known) => `${l.date}|${l.amount}|${l.text.toLowerCase()}`;
const ids = (m: (Known | undefined)[]) => m.map((k) => k?.id);
const run = (lines: Line[], books: Known[], next = doc(), others = [stored()]) => matchLines(next, lines, books, others, base);

test("lines match a booking by date and amount, however they are worded, with multiplicity", () => {
  const books = [known("a", "2025-01-10", -500, "Coffee")];
  expect(ids(run([line("2025-01-10", -500, "Zahlung Kaffee"), line("2025-01-10", -500, "Zahlung Kaffee"), line("2025-01-11", -500)], books))).toEqual(["a", undefined, undefined]);
});

test("among equal amounts the same text is paired first, then the closest", () => {
  const books = [known("bakery", "2025-01-10", -500, "Muster Backerei"), known("kiosk", "2025-01-10", -500, "Muster Kiosk")];
  expect(ids(run([line("2025-01-10", -500, "Kartenzahlung Kiosk Muster"), line("2025-01-10", -500, "Muster Backerei")], books))).toEqual(["kiosk", "bakery"]);
});

test("periods that only meet at a chained boundary day hold different bookings", () => {
  const books = [known("a", "2025-01-31", -500)];
  const next = doc({ kind: "camt053", openingDated: true, start: "2025-01-31", end: "2025-02-28", opening: 0 });
  expect(ids(run([line("2025-01-31", -500, "a")], books, next))).toEqual([undefined]);
  // With a stated period both ends are included: balances that meet prove nothing.
  expect(ids(run([line("2025-01-31", -500)], books, { ...next, openingDated: false }))).toEqual(["a"]);
});

test("documents whose periods do not meet share only a line worded exactly the same", () => {
  const books = [known("a", "2025-01-10", -500, "Coop")];
  const next = doc({ start: "2025-02-01", end: "2025-02-28" });
  expect(ids(run([line("2025-01-10", -500, "Coop")], books, next))).toEqual(["a"]);
  expect(ids(run([line("2025-01-10", -500, "Migros")], books, next))).toEqual([undefined]);
});

const judge = (lines: Line[], books: Known[], next: Doc, others: Doc[]) => contradictions(next, lines, books, others, matchLines(next, lines, books, others, base));
const jan = stored({ opening: 1000, closing: 500 });

test("a booking missing from a day the new document fully covers is a contradiction, and so is the reverse", () => {
  const books = [known("a", "2025-01-10", -500)];
  expect(judge([], books, doc({ closing: 1000 }), [jan])).toMatchObject({ missing: 1 });
  expect(judge([line("2025-01-10", -500), line("2025-01-12", -1)], books, doc({ closing: 499 }), [jan])).toMatchObject({ missing: 0, extra: 1 });
  expect(judge([line("2025-01-10", -500)], books, doc({ closing: 500 }), [jan])).toEqual({ missing: 0, extra: 0, balance: 0, files: [] });
});

test("the first and last day of a CSV export are not claimed to be complete", () => {
  const books = [known("a", "2025-01-31", -500)];
  const csv = doc({ kind: "csv", start: "2025-01-10", end: "2025-01-31", opening: 1000, closing: 1000 });
  expect(judge([], books, csv, [jan])).toEqual({ missing: 0, extra: 0, balance: 0, files: [] });
  expect(judge([], books, { ...csv, kind: "rep" }, [jan])).toMatchObject({ missing: 1 });
});

test("balances that disagree on a common day are a contradiction", () => {
  const books = [known("a", "2025-01-10", -500)];
  expect(judge([line("2025-01-10", -500)], books, doc({ opening: 2000, closing: 1500 }), [jan])).toMatchObject({ balance: 1, files: ["old"] });
});

test("a stored document whose lines are not all known is not used to compare balances", () => {
  const books = [known("a", "2025-01-10", -500)];
  expect(judge([line("2025-01-10", -500)], books, doc({ opening: 2000, closing: 1500 }), [stored({ opening: 1000, closing: 1 })])).toMatchObject({ balance: 0 });
});
