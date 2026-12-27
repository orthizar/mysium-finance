import { expect, test } from "bun:test";
import type { PdfText, Word } from "../pdf";
import { parseKontoauszug } from "./bank-statement";
import { parser as clientis } from "./clientis/kontoauszug";
import closing from "./clientis/kontoauszug/fixtures/closing.words.json";
import { parser as raiffeisen } from "./raiffeisen/kontoauszug";
import turnover from "./raiffeisen/kontoauszug/fixtures/turnover.words.json";
import { parser as valiant } from "./valiant/kontoauszug";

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

const claims = (words: Word[]) => [clientis, valiant, raiffeisen].filter((p) => p.detect({ name: "Kontoauszug.pdf", mime: "application/pdf", pdf: pdf(words) })).map((p) => p.kind);
const without = (words: Word[], text: string) => words.filter((w) => w.text !== text);
const named = (words: Word[], text: string, y1: number): Word[] => [...words, { page: 1, text, x0: 102, y0: y1 - 8, x1: 260, y1 }];

test("each bank claims its own statement only", () => {
  expect(claims(turnover.words)).toEqual(["raiffeisen"]);
  expect(claims(closing.words)).toEqual(["clientis"]);
  expect(claims(named(without(closing.words, "www.clientis.ch"), "Valiant Bank AG", 40))).toEqual(["valiant"]);
});

test("a statement that names no bank, or a bank only as a payee, is claimed by none", () => {
  const unnamed = without(turnover.words, "Raiffeisenbank");
  expect(claims(unnamed)).toEqual([]);
  expect(claims(named(unnamed, "Raiffeisenbank Muster", 409))).toEqual([]);
  expect(claims(named(without(closing.words, "www.clientis.ch"), "Valiant Bank AG", 252))).toEqual([]);
  // And a payee's bank does not add a second claim.
  expect(claims(named(closing.words, "Valiant Bank AG", 252))).toEqual(["clientis"]);
});

test("a misread clientis.ch address is still recognised", () => {
  expect(claims(named(without(closing.words, "www.clientis.ch"), "www.musterbank.cüentis.ch", 40))).toEqual(["clientis"]);
});

const FRANCS = "no currency but francs named";
const failed = (s: { checks: { name: string; ok: boolean }[] }) => s.checks.filter((c) => !c.ok).map((c) => c.name);

test("a statement that names another currency in its header, title or balance rows is not read as francs", () => {
  const eur = closing.words.map((w) => (w.text === "CHF" ? { ...w, text: "EUR" } : w));
  expect(failed(parseKontoauszug({ pages: closing.pages, words: eur }))).toEqual([FRANCS]);
  for (const [text, y1] of [["Kontokorrent in EUR", 60], ["Währung: USD", 60], ["E U R - K o n t o", 60]] as const)
    expect(failed(parseKontoauszug(pdf(named(turnover.words, text, y1))))).toEqual([FRANCS]);
  // A payment in euros inside a booking's text says nothing about the account.
  expect(parseKontoauszug(pdf([...turnover.words, { ...detail, text: "EUR 12.00 zum Kurs 0.95" }])).reconciled).toBe(true);
});
