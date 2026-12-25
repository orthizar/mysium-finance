/** Builds invented Yuh statements in the layouts parsers/yuh/statement reads, for tests and fixtures. */
import type { PdfText, Word } from "../pdf";

const rappen = (s: string) => Math.round(Number(s.replace(/['’]/g, "")) * 100);
export const francs = (r: number) => `${r < 0 ? "-" : ""}${String(Math.floor(Math.abs(r) / 100)).replace(/\B(?=(\d{3})+$)/g, "'")}.${String(Math.abs(r) % 100).padStart(2, "0")}`;

const IBAN = "CH9300762011623852957";

/** A booking: its date, description lines and signed amount ("-12.50"). */
export interface Booking {
  date: string;
  desc: string[];
  amount: string;
}

export interface MonthlyOptions {
  currency?: string;
  opening: string;
  /** One list of bookings per table page. */
  pages: Booking[][];
}

type Put = (page: number, text: string, x0: number, y1: number, x1?: number) => void;

function canvas(size: { width: number; height: number }) {
  const words: Word[] = [];
  const put: Put = (page, text, x0, y1, x1 = x0 + text.length * 3.8) => words.push({ page, text, x0, x1, y0: y1 - 8, y1 });
  /** Right-aligned, as figures are printed. */
  const right = (page: number, text: string, x1: number, y1: number) => put(page, text, x1 - text.length * 3.8, y1, x1);
  const done = (pages: number, bankFrom = 1): PdfText => {
    for (let p = 1; p <= pages; p++) {
      const foot = size.height - 56;
      if (p >= bankFrom) put(p, "Die Bankdienstleistungen für Yuh werden von Swissquote Bank AG erbracht, einer Bank,", 57, foot);
      right(p, `Seite ${p} / ${pages}`, size.width - 48, foot + 8);
    }
    return { pages: Array.from({ length: pages }, () => size), words };
  };
  return { put, right, done };
}

export function monthly({ currency = "CHF", opening, pages }: MonthlyOptions): PdfText {
  const { put, right, done } = canvas({ width: 842, height: 595 });
  put(1, "MUSTER ANNA", 110, 140);
  put(1, "Kontoauszug vom 1. März 2026 bis 31. März 2026", 60, 316);
  put(1, "Konto Nr.", 60, 354);
  put(1, IBAN, 189, 354);
  put(1, "Kontoart", 60, 373);
  put(1, "TRADING", 188, 373);
  put(1, "Währung", 60, 391);
  put(1, currency, 189, 391);
  let balance = rappen(opening);
  let debits = 0;
  let credits = 0;
  let ref = 100000000;
  pages.forEach((bookings, i) => {
    const p = i + 2;
    put(p, "Kontoauszug", 480, 79);
    put(p, "Vom 1. März 2026", 480, 89);
    put(p, "Bis 31. März 2026", 480, 99);
    put(p, "Konto", 60, 147);
    put(p, IBAN, 107, 147);
    for (const [text, x0, x1] of [["Datum", 60, 88], ["Art der Kontobewegung", 126, 228], ["Referenz", 448, 486], ["Belastung", 527, 570], ["Gutschrift", 599, 642], ["Valutadatum", 652, 706], [`Saldo in ${currency}`, 733, 789]] as const)
      put(p, text, x0, 177, x1);
    let y = 194;
    if (i === 0) put(p, "Saldo per 01.03.2026", 126, y);
    else put(p, "Saldo Übertrag", 126, y);
    right(p, francs(balance), 787, y);
    y += 12;
    for (const b of bookings) {
      const n = b.desc.length;
      // A description of one line sits on the row; more lines are centred around it, ten points apart.
      const row = n === 1 ? y : y + 5 * (n - 1);
      b.desc.forEach((line, k) => put(p, line, 126, n === 1 ? row : row - 5 * (n - 1) + 10 * k));
      const amount = rappen(b.amount);
      balance += amount;
      if (amount < 0) debits -= amount;
      else credits += amount;
      put(p, b.date, 60, row);
      put(p, String(++ref), 445, row);
      right(p, francs(Math.abs(amount)), amount < 0 ? 570 : 642, row);
      put(p, b.date, 656, row, 701);
      right(p, francs(balance), 787, row);
      y = row + 5 * (n - 1) + 11;
    }
    if (i < pages.length - 1) {
      put(p, "Saldo Übertrag", 126, y + 4);
      right(p, francs(balance), 787, y + 4);
    } else {
      put(p, "Neuer Saldo", 126, y + 4);
      right(p, francs(debits), 570, y + 4);
      right(p, francs(credits), 642, y + 4);
      put(p, "31.03.2026", 656, y + 4, 701);
      right(p, francs(balance), 787, y + 4);
    }
  });
  return done(pages.length + 1);
}

export interface OverviewSection {
  currency: string;
  opening: string;
  bookings: Booking[];
}

/** The overview: one page per currency after the cover. */
export function overview(sections: OverviewSection[]): PdfText {
  const { put, right, done } = canvas({ width: 595, height: 842 });
  const summary = (s: number) => francs(s).replaceAll("'", ",");
  put(1, "MUSTER ANNA", 32, 104);
  put(1, "IBAN", 32, 176);
  put(1, IBAN, 169, 176);
  put(1, "Kontoauszug vom 01.03.2026 bis 31.03.2026", 32, 288);
  let ref = 200000000;
  sections.forEach((s, i) => {
    const p = i + 2;
    put(p, "KONTOAUSZUG", 482, 23);
    put(p, "Vom 01.03.2026 bis 31.03.2026", 447, 33);
    put(p, `IBAN : ${IBAN}`, 437, 78);
    put(p, `KONTOAUSZUG in ${s.currency}`, 31, 145);
    const amounts = s.bookings.map((b) => rappen(b.amount));
    const closing = amounts.reduce((a, b) => a + b, rappen(s.opening));
    const figures: [string, number][] = [
      ["Saldo per 01.03.2026", rappen(s.opening)],
      ["Total belastung", -amounts.filter((a) => a < 0).reduce((a, b) => a + b, 0)],
      ["Total gutschrift", amounts.filter((a) => a > 0).reduce((a, b) => a + b, 0)],
      ["Saldo per 31.03.2026", closing],
    ];
    figures.forEach(([label, value], k) => {
      put(p, label, 31, 159 + 14 * k);
      right(p, summary(value), 235, 159 + 14 * k);
    });
    for (const [text, x0, x1] of [["Datum", 31, 59], ["Information", 78, 129], ["Referenz", 263, 300], ["Belastung", 324, 366], ["Gutschrift", 386, 430], ["Valuta-", 435, 466], ["Saldo", 535, 559]] as const)
      put(p, text, x0, 219, x1);
    put(p, "datum", 435, 230);
    let y = 242;
    let balance = rappen(s.opening);
    for (const b of s.bookings) {
      const amount = rappen(b.amount);
      balance += amount;
      put(p, b.date, 31, y);
      b.desc.forEach((line, k) => put(p, line, 78, y + 9.5 * k, Math.min(78 + line.length * 3.8, 245)));
      put(p, String(++ref), 258, y, 300);
      if (amount < 0) {
        right(p, francs(-amount), 366, y);
        put(p, b.date, 433, y, 474);
      } else put(p, `${francs(amount)} ${b.date}`, 404, y, 474);
      right(p, francs(balance), 559, y);
      y += 9.5 * (b.desc.length - 1) + 15;
    }
    put(p, `Total ${s.currency}`, 382, y + 2);
    right(p, francs(closing), 559, y + 2);
  });
  return done(sections.length + 1);
}

/**
 * The overview with headings in mixed case: a column header in capitals, figures with their currency,
 * debits and credits left-aligned, opening and closing rows, and the bank's name not on page 1.
 */
export function byCurrency(sections: OverviewSection[]): PdfText {
  const { put, right, done } = canvas({ width: 595, height: 842 });
  const closings = sections.map((s) => s.bookings.reduce((a, b) => a + rappen(b.amount), rappen(s.opening)));
  put(1, "Dein Kontoauszug", 28, 122);
  put(1, "Kontoauszug vom 01.03.2026 bis 31.03.2026", 28, 136);
  put(1, "Endsaldo aufgeteilt auf alle Währungen", 46, 324);
  sections.forEach((s, i) => {
    put(1, `${francs(closings[i]!)} ${s.currency}`, 49 + 175 * i, 362);
  });
  put(1, "allgemeinen Bedingungen für Yuh-Konten", 85, 753);
  let ref = 300000000;
  sections.forEach((s, i) => {
    const p = i + 2;
    put(p, "Dokument erstellt am 01.04.2026", 450, 30);
    put(p, `IBAN : ${IBAN}`, 77, 38, 208);
    put(p, "Vom 01.03.2026 bis 31.03.2026", 457, 38);
    put(p, `Kontoauszug in ${s.currency}`, 31, 100);
    const amounts = s.bookings.map((b) => rappen(b.amount));
    const figures: [string, number][] = [
      ["Saldo per 01.03.2026", rappen(s.opening)],
      ["Total Belastung", -amounts.filter((a) => a < 0).reduce((a, b) => a + b, 0)],
      ["Total Gutschrift", amounts.filter((a) => a > 0).reduce((a, b) => a + b, 0)],
      ["Saldo per 31.03.2026", closings[i]!],
    ];
    figures.forEach(([label, value], k) => {
      put(p, label, 31, 121 + 15 * k, 105);
      right(p, francs(value), 207, 121 + 15 * k);
      put(p, s.currency, 209, 121 + 15 * k, 221);
    });
    for (const [text, x0, x1] of [["DATUM", 31, 59], ["INFORMATION", 78, 131], ["REFERENZ", 232, 270], ["BELASTUNG", 282, 327], ["GUTSCHRIFT", 351, 398], ["VALUTA-DATUM", 422, 482], [`SALDO (${s.currency})`, 518, 561]] as const)
      put(p, text, x0, 193, x1);
    let y = 209;
    let balance = rappen(s.opening);
    const balanceRow = (label: string) => {
      put(p, "01.03.2026", 31, y, 69);
      put(p, label, 78, y, 138);
      right(p, francs(balance), 559, y);
      y += 37;
    };
    balanceRow("Anfangsbestand");
    // A section without bookings prints a zero of its own.
    if (!s.bookings.length) {
      right(p, "0.00", 559, y);
      y += 37;
    }
    for (const b of s.bookings) {
      const amount = rappen(b.amount);
      balance += amount;
      put(p, b.date, 31, y, 69);
      b.desc.forEach((line, k) => put(p, line, 78, y + 8.5 * k, Math.min(78 + line.length * 3.8, 215)));
      put(p, String(++ref), 228, y, 269);
      put(p, francs(Math.abs(amount)), amount < 0 ? 282 : 351, y);
      put(p, b.date, 432, y, 469);
      right(p, francs(balance), 559, y);
      y += 8.5 * (b.desc.length - 1) + 37;
    }
    balanceRow("Schlussbilanz");
    put(p, "Die vorliegende Benachrichtigung sowie die Transaktionen", 85, 753);
  });
  return done(sections.length + 1, 2);
}
