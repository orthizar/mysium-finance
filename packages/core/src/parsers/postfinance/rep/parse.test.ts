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

/** [date, label, credit?, debit?, saldo?] rows on one page. */
function page(n: number, period: string, rows: [string, string, string?, string?, string?][]): Word[] {
  const ws = [w(`Kontoauszug ${period}`, 40, 200, 60), ...header(100)];
  rows.forEach(([date, label, credit, debit, saldo], i) => {
    const y = 120 + i * 20;
    if (date) ws.push(w(date, 40, 72, y));
    ws.push(w(label, 112, 160, y));
    if (credit) ws.push(w(credit, 310, 340, y));
    if (debit) ws.push(w(debit, 370, 400, y));
    if (saldo) ws.push(w(saldo, 480, 520, y));
  });
  return ws.map((x) => ({ ...x, page: n }));
}

const JAN = "01.01.2026 - 31.01.2026";

test("rep with bookings after the closing balance does not reconcile", () => {
  const words = page(1, JAN, [
    ["", "Kontostand", "", "", "1000.00"],
    ["05.01.26", "Gutschrift", "500.00"],
    ["", "Kontostand", "", "", "1500.00"],
    // The rest of a list whose closing balance is missing; it nets to zero.
    ["06.01.26", "Zahlung", "", "200.00"],
    ["07.01.26", "Storno", "200.00"],
  ]);
  expect(parseRep({ pages: [{ width: 595, height: 842 }], words }).reconciled).toBe(false);
});

test("rep holding two statements of different periods does not reconcile", () => {
  const jan = page(1, JAN, [
    ["", "Kontostand", "", "", "1000.00"],
    ["05.01.26", "Gutschrift", "500.00"],
    ["", "Kontostand", "", "", "1500.00"],
  ]);
  const feb = page(2, "01.02.2026 - 28.02.2026", [
    ["", "Kontostand", "", "", "1500.00"],
    ["05.02.26", "Gutschrift", "100.00"],
    ["", "Kontostand", "", "", "1600.00"],
  ]);
  const pages = [{ width: 595, height: 842 }, { width: 595, height: 842 }];
  expect(parseRep({ pages, words: jan }).reconciled).toBe(true);
  expect(parseRep({ pages, words: [...jan, ...feb] }).reconciled).toBe(false);
});

test("rep naming another currency above its table, in its header or on a balance row is not read as francs", () => {
  const statement = (extra: Word[], head = header(100)): PdfText => ({
    pages: [{ width: 595, height: 842 }],
    words: [...head, w("Kontostand", 112, 160, 120), w("1000.00", 480, 520, 120), w("01.12.26", 40, 72, 140), w("Kauf EUR 3.00", 112, 180, 140), w("5.00", 380, 400, 140), w("Kontostand", 112, 160, 160), w("995.00", 484, 520, 160), ...extra],
  });
  expect(parseRep(statement([])).reconciled).toBe(true);
  for (const bad of [statement([w("Währung: EUR", 40, 110, 60)]), statement([w("EUR", 525, 545, 100)]), statement([w("USD", 165, 185, 160)])])
    expect(parseRep(bad).checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["no currency but francs named"]);
});
