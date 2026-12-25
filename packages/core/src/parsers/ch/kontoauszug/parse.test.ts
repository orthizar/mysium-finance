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

const own = turnover.words.find((w) => w.text.startsWith("CH93"))!;
const detail: Word = { page: 1, text: "CH56 0483 5012 3456 7800 9", x0: 102, y0: 410, x1: 210, y1: 418 };

test("a payee's IBAN in a detail line never becomes the account", () => {
  const r = parseKontoauszug(pdf([...turnover.words, detail]));
  expect(r.account).toBe(own.text.replace(/\s/g, ""));
  expect(r.reconciled).toBe(true);
  // Nor when the one in the header area cannot be read.
  const unread = parseKontoauszug(pdf([...turnover.words.filter((w) => w !== own), detail]));
  expect(unread.account).toBe("");
  expect(unread.reconciled).toBe(false);
});

test("a booking outside the printed period goes to review", () => {
  const moved = turnover.words.map((w) => (w.text === "15.03.25" ? { ...w, text: "15.03.24" } : w));
  expect(parseKontoauszug(pdf(moved)).reconciled).toBe(false);
});

test("a statement without a period line goes to review", () => {
  expect(parseKontoauszug(pdf(turnover.words.filter((w) => !w.text.startsWith("Kontoauszug")))).reconciled).toBe(false);
});

test("a letter-spaced date merged with its label into one word still books the row", () => {
  const merged: Word = { page: 1, text: "3 1.12.25 Abschlussbetreffnis", x0: 60, y0: 422, x1: 178, y1: 430 };
  const words = [...turnover.words.filter((w) => w.text !== "31.12.25." && w.text !== "Abschlussbetreffnis"), merged];
  const r = parseKontoauszug(pdf(words));
  expect(r.txns.map((t) => [t.date, t.amount, t.text])).toContainEqual(["2025-12-31", 1_000, "Abschlussbetreffnis"]);
  expect(r.reconciled).toBe(true);
});

test("an account statement of another layout is not claimed", () => {
  const words = turnover.words.filter((w) => w.text !== "Raiffeisenbank");
  expect(parser.detect({ name: "Kontoauszug.pdf", mime: "application/pdf", pdf: pdf(words) })).toBeNull();
});
