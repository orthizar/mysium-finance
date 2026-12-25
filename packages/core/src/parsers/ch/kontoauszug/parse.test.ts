import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parser, parseKontoauszug } from ".";
import turnover from "./fixtures/turnover.words.json";

const pdf = (words: Word[]): PdfText => ({ pages: turnover.pages, words });

test("a scan's amounts a few points below their label still belong to the row", () => {
  const shifted = turnover.words.map((w) => (/^[\d'.]+\.\d{2}$/.test(w.text) && w.y1 > 360 ? { ...w, y0: w.y0 + 3, y1: w.y1 + 3 } : w));
  const r = parseKontoauszug(pdf(shifted));
  expect(r.reconciled).toBe(true);
  expect(r.txns.map((t) => t.amount)).toEqual([20_000, 1_000]);
});

test("a missed booking, a missing turnover row or an unreadable IBAN goes to review", () => {
  const without = (drop: (w: Word) => boolean) => parseKontoauszug(pdf(turnover.words.filter((w) => !drop(w)))).reconciled;
  expect(without((w) => w.y1 === 395)).toBe(false);
  expect(without((w) => w.y1 === 575)).toBe(false);
  expect(without((w) => w.text.startsWith("CH93"))).toBe(false);
});

test("an account statement of another layout is not claimed", () => {
  const words = turnover.words.filter((w) => w.text !== "Raiffeisenbank");
  expect(parser.detect({ name: "Kontoauszug.pdf", mime: "application/pdf", pdf: pdf(words) })).toBeNull();
});
