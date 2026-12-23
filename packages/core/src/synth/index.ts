/**
 * Invented documents in the layouts the PostFinance parsers read, reconciling by construction and
 * the same for the same seed (RFC 0005). Each comes with the totals it was built from, so a test
 * can hold a parser to them. For fuzzing and for fixtures; it says nothing about real layouts the
 * parsers have not seen.
 */
import type { PdfText, Word } from "../pdf";
import { francs, MERCHANTS, PERSONS, rng, spacedIban, SYNTHETIC_IBANS } from "../synthetic";
import { CHAR_WIDTH } from "../synthetic-pdf";

export interface SynthDoc {
  /** A file name the parser claims. */
  name: string;
  /** Short case name, used for output files. */
  id: string;
  pdf: PdfText;
  /** What the document was built from, in Rappen (counts as they are). */
  totals: Record<string, number>;
}

export interface SynthOptions {
  seed: number;
  /** Monthly documents to make; yearly ones (interest, tax, holdings) are made once. */
  months?: number;
}

type Random = ReturnType<typeof rng>;

const SIZE = 8;
const WIDTH = 595;
const HEIGHT = 842;
const YEAR = 2025;

/** A page builder: `at` places text by its left edge, `right` by its right edge. */
function sheet() {
  const words: Word[] = [];
  let pages = 1;
  let y = 50;
  const width = (t: string) => t.length * CHAR_WIDTH * SIZE;
  const at = (text: string, x0: number) => void words.push({ page: pages, text, x0, x1: x0 + width(text), y0: y - SIZE, y1: y });
  return {
    at,
    right: (text: string, x1: number) => at(text, x1 - width(text)),
    /** Next line; false when it did not fit and a new page began. */
    down(step = 15) {
      y += step;
      if (y <= HEIGHT - 60) return true;
      pages++;
      y = 50;
      return false;
    },
    pdf: (): PdfText => ({ pages: Array.from({ length: pages }, () => ({ width: WIDTH, height: HEIGHT })), words }),
  };
}

const two = (n: number) => String(n).padStart(2, "0");
const date = (day: number, month: number, short = false) => `${two(day)}.${two(month)}.${short ? YEAR % 100 : YEAR}`;
const lastDay = (month: number) => new Date(Date.UTC(YEAR, month, 0)).getUTCDate();
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** `n` days of a month, in order. */
const days = (r: Random, n: number) => Array.from({ length: n }, () => r.int(1, 28)).sort((a, b) => a - b);

function rep({ seed, months = 1 }: SynthOptions): SynthDoc[] {
  const r = rng(seed);
  const [CREDIT, DEBIT, VALUTA, SALDO] = [340, 420, 475, 560];
  let balance = r.int(200_000, 2_000_000);
  return Array.from({ length: months }, (_, m) => {
    const month = (m % 12) + 1;
    const s = sheet();
    const header = () => {
      s.at("Datum", 40);
      s.at("Text", 112);
      s.right("Gutschrift", CREDIT);
      s.right("Lastschrift", DEBIT);
      s.at("Valuta", 430);
      s.right("Saldo", SALDO);
      s.down();
    };
    s.at(`Kontoauszug ${date(1, month)} - ${date(lastDay(month), month)}`, 40);
    s.down();
    s.at(`IBAN ${spacedIban(SYNTHETIC_IBANS[0])}`, 40);
    s.down();
    s.at(PERSONS[0]!, 40);
    s.down(25);
    header();
    const opening = balance;
    s.at("Kontostand", 112);
    s.right(francs(opening), SALDO);
    const amounts: number[] = [];
    const line = () => {
      if (!s.down()) header();
    };
    for (const day of days(r, r.int(3, 45))) {
      const incoming = r.next() < 0.2;
      const amount = incoming ? r.int(1_000, 900_000) : -r.int(100, 80_000);
      amounts.push(amount);
      line();
      s.at(date(day, month, true), 40);
      s.at(r.pick(MERCHANTS), 112);
      s.right(francs(Math.abs(amount)), incoming ? CREDIT : DEBIT);
      s.right(date(day, month, true), VALUTA);
      if (r.next() < 0.5) {
        line();
        s.at(r.pick(PERSONS), 112);
      }
    }
    const credits = sum(amounts.filter((a) => a > 0));
    const debits = -sum(amounts.filter((a) => a < 0));
    balance = opening + credits - debits;
    line();
    s.at(date(lastDay(month), month, true), 40);
    s.at("Total", 112);
    s.right(francs(credits), CREDIT);
    s.right(francs(debits), DEBIT);
    line();
    s.at("Kontostand", 112);
    s.right(francs(balance), SALDO);
    return {
      id: `statement-${two(m + 1)}`,
      name: `REP_synthetic_${two(m + 1)}.pdf`,
      pdf: s.pdf(),
      totals: { opening, closing: balance, bookings: amounts.length, credits, debits },
    };
  });
}

function kk({ seed, months = 1 }: SynthOptions): SynthDoc[] {
  const r = rng(seed);
  const AMOUNT = 540;
  let previous = r.int(1_000, 40_000) * 5;
  return Array.from({ length: months }, (_, m) => {
    const month = (m % 12) + 1;
    const charges = days(r, r.int(1, 15)).map((day) => ({ day, amount: r.int(100, 30_000), shop: r.pick(MERCHANTS) }));
    const tx = sum(charges.map((c) => c.amount));
    const pay = -previous;
    // Cash rounding: the printed balance is a multiple of 5 Rappen.
    const next = Math.round((previous + pay + tx) / 5) * 5;
    const s = sheet();
    s.at("Kartenkonto 0000 0000 0000", 40);
    s.down();
    s.at(`Rechnungsperiode ${date(1, month, true)} – ${date(lastDay(month), month, true)}`, 40);
    s.down();
    s.at("Saldo letzte Rechnung / Total Zahlungen / Total Transaktionen / Saldo neue Rechnung", 40);
    s.down();
    [previous, pay, tx, next].forEach((v, i) => s.at(francs(v), 40 + i * 100));
    s.down();
    s.at("Buchung", 40);
    s.at("Einkauf", 100);
    s.at("Betrag in CHF", 478);
    s.down();
    s.at("Ihre Zahlungen", 40);
    s.down();
    s.at(`${date(5, month, true)} Zahlung`, 40);
    s.right(francs(pay), AMOUNT);
    s.down();
    s.at("Total Zahlungen", 40);
    s.right(francs(pay), AMOUNT);
    s.down();
    s.at("Transaktionen", 40);
    for (const c of charges) {
      s.down();
      s.at(`${date(c.day, month, true)} ${date(c.day, month, true)} ${c.shop}`, 40);
      s.right(francs(c.amount), AMOUNT);
    }
    s.down();
    s.at("Total Kartenkonto", 40);
    s.right(francs(tx), AMOUNT);
    const totals = { previous, payments: pay, charges: tx, next, bookings: charges.length + 1 };
    previous = next;
    return { id: `bill-${two(m + 1)}`, name: `KK_Abrechnung_synthetic_${two(m + 1)}.pdf`, pdf: s.pdf(), totals };
  });
}

/** The Datum / Gutschrift / Lastschrift / Saldo table of both interest closings. */
function interestSheet(account: string) {
  const s = sheet();
  const [CREDIT, DEBIT, SALDO] = [340, 420, 540];
  const row = (label: string, v: { date?: string; credit?: number; debit?: number; saldo?: number }) => {
    s.down();
    if (v.date) s.at(v.date, 40);
    s.at(label, 112);
    if (v.credit !== undefined) s.right(francs(v.credit), CREDIT);
    if (v.debit !== undefined) s.right(francs(v.debit), DEBIT);
    if (v.saldo !== undefined) s.right(francs(v.saldo), SALDO);
  };
  s.at(`Zinsabschluss ${YEAR}`, 40);
  s.down();
  s.at(account, 40);
  s.down(25);
  s.at("Datum", 40);
  s.at("Text", 112);
  s.right("Gutschrift", CREDIT);
  s.right("Lastschrift", DEBIT);
  s.right("Saldo", SALDO);
  return { s, row };
}

function kkInterest({ seed }: SynthOptions): SynthDoc[] {
  const r = rng(seed);
  const interest = r.int(10, 5_000);
  const balance = r.int(10_000, 500_000);
  const { s, row } = interestSheet("Kartenkonto 0000 0000 0000");
  row("Sollzins 9,5%", { debit: interest });
  row("Kontostand", { date: date(31, 12), saldo: balance });
  return [{ id: "closing", name: "KK_Zinsabschluss_synthetic.pdf", pdf: s.pdf(), totals: { interest, balance } }];
}

function tax({ seed }: SynthOptions): SynthDoc[] {
  const r = rng(seed);
  const before = r.int(100_000, 9_000_000);
  const gross = r.int(100, 90_000);
  const withheld = Math.round(gross * 0.35);
  const net = gross - withheld;
  const { s, row } = interestSheet(`IBAN ${spacedIban(SYNTHETIC_IBANS[0])}`);
  row("Kontostand", { date: date(31, 12), saldo: before });
  row("Bruttozins", { credit: gross });
  row("Zins", { credit: gross });
  row("Verrechnungssteuer", { debit: withheld });
  row("Nettozins", { credit: net });
  row("Kontostand nach Zinsabschluss", { saldo: before + net });
  row("Total Gebühren", { debit: 0 });
  return [{ id: "closing", name: "TAX_synthetic.pdf", pdf: s.pdf(), totals: { grossInterest: gross, withholdingTax: withheld, netInterest: net, balance: before + net } }];
}

function cre({ seed, months = 1 }: SynthOptions): SynthDoc[] {
  const r = rng(seed);
  return Array.from({ length: months }, (_, m) => {
    const month = (m % 12) + 1;
    const payments = Array.from({ length: r.int(1, 8) }, () => ({ amount: r.int(100, 400_000), to: r.pick(MERCHANTS) }));
    const total = sum(payments.map((p) => p.amount));
    const s = sheet();
    s.at("Zahlungsbestätigung", 40);
    s.down();
    s.at(`Datum: ${date(r.int(1, 28), month)}`, 40);
    s.down(25);
    s.at("Empfänger", 40);
    s.at("Betrag", 470);
    for (const p of payments) {
      s.down();
      s.at("CHF", 40);
      s.right(francs(p.amount), 540);
      s.down();
      s.at(p.to, 80);
    }
    s.down();
    s.at("Total", 40);
    s.right(francs(total), 540);
    s.down();
    s.at("Preis", 40);
    s.right("0.00", 540);
    return { id: `confirmation-${two(m + 1)}`, name: `CRE_synthetic_${two(m + 1)}.pdf`, pdf: s.pdf(), totals: { payments: payments.length, total } };
  });
}

/** The head every fund document shares. */
function fundSheet(title: string, day: string) {
  const s = sheet();
  s.at(title, 40);
  s.down();
  s.at(`Datum: ${day}`, 40);
  s.down();
  s.at("Depot-Nr.: 000.000.001", 40);
  const row = (label: string, value: number) => {
    s.down();
    s.at(label, 40);
    s.right(francs(value), 540);
  };
  const line = (text: string) => {
    s.down();
    s.at(text, 40);
  };
  return { s, row, line };
}

const FUND = { name: "Muster Fonds", isin: "CH0000000001" };
/** Units in thousandths, price in Rappen: the value in Rappen. */
const worth = (milli: number, price: number) => Math.round((milli * price) / 1000);
const units = (milli: number) => (milli / 1000).toFixed(3);

function dep({ seed, months = 1 }: SynthOptions): SynthDoc[] {
  const r = rng(seed);
  const doc = (id: string, s: ReturnType<typeof sheet>, totals: Record<string, number>): SynthDoc => ({ id, name: `DEP_synthetic_${id}.pdf`, pdf: s.pdf(), totals });

  const trades = Array.from({ length: months }, (_, m) => {
    const month = (m % 12) + 1;
    const [q, price, commission] = [r.int(500, 40_000), r.int(5_000, 30_000), r.int(50, 500)];
    const gross = worth(q, price);
    const { s, row, line } = fundSheet("Transaktionsabrechnung Fondssparplan", date(14, month));
    s.down(20);
    s.at("Position", 40);
    s.at("Anteile", 330);
    s.at("Kurs", 430);
    s.down();
    s.at(FUND.name, 40);
    s.at(units(q), 330);
    s.at(francs(price), 430);
    line(`ISIN ${FUND.isin}`);
    row("Kurswert", gross);
    row("Kommission", commission);
    row("Total", gross + commission);
    return doc(`trade-${two(m + 1)}`, s, { gross, commission, total: -(gross + commission) });
  });

  const [q, rate] = [r.int(10_000, 90_000), r.int(100, 900)];
  const gross = worth(q, rate);
  const withheld = Math.round(gross * 0.35);
  const distribution = fundSheet("Ausschüttung", date(20, 6));
  distribution.s.down(20);
  distribution.s.at(FUND.name, 40);
  distribution.s.at(units(q), 330);
  distribution.line(`ISIN ${FUND.isin}`);
  distribution.line(`Ausführung: ${date(20, 6)}`);
  distribution.line("Ausschüttung");
  distribution.s.at("CHF", 130);
  distribution.s.right(francs(rate), 300);
  distribution.row("Betrag", gross);
  distribution.row("Verrechnungssteuer", withheld);
  distribution.row("Total", gross - withheld);

  const parts = [r.int(100, 900), r.int(100, 900), r.int(100, 900)];
  const fee = sum(parts);
  const custody = fundSheet("Gebührenbelastung", date(31, 3));
  custody.line("Depotgebühren");
  ["Januar", "Februar", "März"].forEach((name, i) => custody.row(name, parts[i]!));
  custody.row("Depotgebühren inkl. MWST", fee);
  custody.row("Total", fee);

  const positions = Array.from({ length: r.int(1, 6) }, (_, i) => {
    const [milli, cost, price] = [r.int(1_000, 90_000), r.int(5_000, 30_000), r.int(5_000, 30_000)];
    return { isin: `CH${String(i + 1).padStart(10, "0")}`, milli, cost, price, value: worth(milli, price) };
  });
  const listed = sum(positions.map((p) => p.value));
  const statement = sheet();
  statement.at(`Depotauszug per ${date(31, 12)}`, 40);
  statement.down(25);
  statement.at("Positionsliste", 40);
  for (const p of positions) {
    statement.down();
    statement.at(p.isin, 40);
    statement.at("Fonds", 110);
    statement.at("CHF", 160);
    statement.right(units(p.milli), 230);
    statement.right(francs(p.cost), 290);
    statement.right(francs(p.price), 350);
    statement.at(date(31, 12), 368);
    statement.right(francs(p.value), 480);
    statement.right(francs(p.value), 550);
  }
  statement.down();
  statement.at("Total", 40);
  statement.right(francs(listed), 550);
  statement.down();
  statement.at("Endwert", 40);
  statement.right(francs(listed), 550);

  return [
    ...trades,
    doc("distribution", distribution.s, { gross, tax: withheld, total: gross - withheld }),
    doc("custody-fee", custody.s, { gross: fee, total: -fee }),
    doc("holdings", statement, { positions: positions.length, value: listed }),
  ];
}

export const GENERATORS: Record<string, (o: SynthOptions) => SynthDoc[]> = {
  "postfinance.rep": rep,
  "postfinance.kk": kk,
  "postfinance.kk_interest": kkInterest,
  "postfinance.dep": dep,
  "postfinance.tax": tax,
  "postfinance.cre": cre,
};
