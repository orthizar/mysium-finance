import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseRep } from ".";

const w = (text: string, x0: number, x1: number, y1: number): Word => ({ page: 1, text, x0, x1, y0: y1 - 8, y1 });

// Header columns right-align at Gutschrift 340, Lastschrift 400, Valuta 470, Saldo 520.
const header = (y: number) => [
  w("Datum", 40, 65, y),
  w("Text", 112, 130, y),
  w("Gutschrift", 300, 340, y),
  w("Lastschrift", 360, 400, y),
  w("Valuta", 410, 440, y),
  w("Saldo", 490, 520, y),
];

test("rep joins every digit group of a debit of a million or more", () => {
  const pdf: PdfText = {
    pages: [{ width: 595, height: 842 }],
    words: [
      ...header(100),
      w("Kontostand", 112, 160, 120),
      w("2", 485, 488, 120),
      w("000", 491, 503, 120),
      w("000.00", 506, 520, 120),
      w("01.12.26", 40, 72, 140),
      w("Zahlung", 112, 150, 140),
      // "1 000 000.00" right-aligned under Lastschrift; "1" alone sits nearer Gutschrift.
      w("1", 352, 355, 140),
      w("000", 358, 370, 140),
      w("000.00", 373, 400, 140),
      w("01.12.26", 440, 470, 140),
      w("Kontostand", 112, 160, 160),
      w("1", 485, 488, 160),
      w("000", 491, 503, 160),
      w("000.00", 506, 520, 160),
    ],
  };
  const s = parseRep(pdf);
  expect(s.txns.map((t) => t.amount)).toEqual([-100_000_000]);
  expect(s.opening).toBe(200_000_000);
  expect(s.closing).toBe(100_000_000);
  expect(s.reconciled).toBe(true);
});

test("rep without a closing balance does not reconcile, even when bookings net to zero", () => {
  const pdf: PdfText = {
    pages: [{ width: 595, height: 842 }],
    words: [
      ...header(100),
      w("Kontostand", 112, 160, 120),
      w("1000.00", 480, 520, 120),
      w("01.12.26", 40, 72, 140),
      w("Gutschrift", 112, 150, 140),
      w("500.00", 310, 340, 140),
      w("Lastschrift", 112, 150, 160),
      w("500.00", 370, 400, 160),
    ],
  };
  const s = parseRep(pdf);
  expect(s.txns.length).toBe(2);
  expect(s.reconciled).toBe(false);
});
