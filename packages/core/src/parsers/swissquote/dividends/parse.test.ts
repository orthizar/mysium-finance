import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseDividends } from ".";
import fixture from "./fixtures/statement.words.json";

const words = fixture.words as Word[];
const run = (ws: Word[]) => parseDividends({ pages: fixture.pages, words: ws } as PdfText);

test("a payment line that is not read fails the parse, also when its amount is within the rounding", () => {
  // A one-Rappen entry without a date: the totals still agree within the tolerance.
  const small: Record<string, string> = { "2.00": "0.01", "0.70": "0.00", "1.30": "0.01" };
  const line = words.filter((w) => w.page === 2 && w.y1 === 199 && w.text !== "15.09.25").map((w) => ({ ...w, y0: w.y0 + 12, y1: w.y1 + 12, text: small[w.text] ?? w.text }));
  const r = run([...words, ...line]);
  expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["lines with an amount that were not read"]);
});

test("a total may differ by one Rappen, not more", () => {
  const off = (net: string) => run(words.map((w) => (w.y1 === 372 && w.text === "5.63" ? { ...w, text: net } : w))).reconciled;
  expect([off("5.64"), off("5.65")]).toEqual([true, false]);
});
