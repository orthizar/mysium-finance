import { validIban } from "../iban";
import { lines, mergeWords, type PdfText, type Word } from "../pdf";
import { box, check, francsOnly, isoDate, joinThousands, namesForeign, rappen, sum, text, total, type Check, type ParsedStatement, type ParsedTxn } from "./common";
import type { DocInput, Parser } from "./contract";

/** Scans put the cells of one row a few points apart. */
const rowsOf = (words: Word[]) => lines(words, 6).map((l) => mergeWords(l));

/** A line without any space: scans with a text layer letter-space their words ("S a l d o"). */
export const compactLine = (s: string) => s.replace(/\s/g, "");

/** The table's header row: "Datum Text (Valuta) Belastung Gutschrift Saldo". "l" is often read as "t". */
export const isTableHeader = (compact: string) => /Be[lt]astung/.test(compact) && compact.includes("Gutschrift") && /Sa[lt]do/.test(compact);

/** What a row of the closing is, by how it starts. */
export const ROWS = {
  opening: /^.{0,2}?Sa[lt]dovortrag/,
  /** Closing balance with the turnover: "Saldo per 31.12.…  debits  credits  balance". */
  per: /^Sa[lt]doper\d/,
  closing: /^(Sch[lt]usssa[lt]do|Sa[lt]dozuIhren(Gunsten|Lasten))/,
  turnover: /^Umsatz/,
};

/** A letter-spaced word ("S a l d o") closed up again. */
const despace = (s: string) => {
  const parts = s.split(" ");
  return parts.length > 2 && parts.join("").length < parts.length * 1.6 ? parts.join("") : s;
};

/** A scan's text layer may deliver "31.12.25 Saldo der …" as one word: the date is a cell of its own. */
function splitDate(line: Word[]): Word[] {
  const first = line[0]!;
  // Letter-spacing also splits the digits of a day, month or year ("3 1.12.25").
  const m = /^\s*(\d ?\d ?\. ?\d ?\d ?\. ?\d ?\d(?: ?\d ?\d)?)\s+([A-Za-z].*)$/.exec(first.text);
  if (!m) return line;
  return [{ ...first, text: m[1]!, x1: first.x0 + 36 }, { ...first, text: m[2]!, x0: first.x0 + 40 }, ...line.slice(1)];
}

type Col = "debit" | "credit" | "saldo";

/**
 * The table every bank's year-end statement shares: an opening balance, dated bookings, the
 * turnover and the closing balance. Columns are found from the header row on each page.
 * Which bank a document is from is decided by each bank's parser (bankStatement below).
 */
export function parseKontoauszug(pdf: PdfText): ParsedStatement {
  let cols: { name: Col; x1: number }[] = [];
  let textX = 0;
  let dateX = 0;
  let page = 0;
  let inTable = false;
  let opening: number | undefined;
  let closing: number | undefined;
  let periodStart: string | undefined;
  let periodEnd: string | undefined;
  let balanceErrors = 0;
  let closingErrors = 0;
  let late = 0;
  let balance = 0;
  let cur: ParsedTxn | undefined;
  const txns: ParsedTxn[] = [];
  const turnovers: { debit: number; credit: number }[] = [];
  const summary: { opening?: number; debit?: number; credit?: number; closing?: number } = {};
  const periods = new Set<string>();
  const ibans = new Set<string>();
  let iban = "";
  // IBANs above the table on this page: the account is printed there; below it are payees.
  let above: string[] = [];
  let headed = false;
  // Lines naming another currency: in the headings, the title above them and the balance rows.
  let foreign = 0;
  let foreignAbove = 0;

  const close = (value: number) => {
    if (closing !== undefined && closing !== value) closingErrors++;
    closing = value;
    cur = undefined;
  };

  for (const line of rowsOf(pdf.words)) {
    const compact = compactLine(text(line));
    if (line[0]!.page !== page) {
      page = line[0]!.page;
      inTable = false;
      cur = undefined;
      above = [];
      headed = false;
      foreignAbove = 0;
    }
    const found = /CH\d{2}[0-9A-Z]{17}/.exec(compact)?.[0];
    const account = found && validIban(found) ? found : undefined;
    if (account && !headed) above.push(account);
    const per = /Kontoauszug(\d{2}\.\d{2}\.\d{4})[-–]*(\d{2}\.\d{2}\.\d{4})/.exec(compact);
    if (per) {
      [periodStart, periodEnd] = [isoDate(per[1]!), isoDate(per[2]!)];
      periods.add(`${periodStart} ${periodEnd}`);
    }
    // Above the table it counts once the page turns out to have one: a page of terms does not.
    if (!headed && namesForeign(text(line))) foreignAbove++;

    if (isTableHeader(compact)) {
      if (!headed) foreign += foreignAbove;
      else if (namesForeign(text(line))) foreign++;
      const at = (re: RegExp) => line.find((w) => re.test(compactLine(w.text)));
      const debit = at(/Be[lt]astung/);
      const credit = at(/Gutschrift/);
      // "CHF" after "Saldo" marks the right edge of the balance column.
      const saldo = at(/^CHF$/) ?? at(/Sa[lt]do/);
      if (debit && credit && saldo) {
        cols = [{ name: "debit", x1: debit.x1 }, { name: "credit", x1: credit.x1 }, { name: "saldo", x1: saldo.x1 }];
        dateX = at(/Datum/)?.x0 ?? 0;
        textX = at(/Text/)?.x0 ?? dateX + 38;
        inTable = true;
        headed = true;
        for (const a of above) ibans.add((iban = a));
      }
      continue;
    }

    if (!inTable) {
      // The summary block above the table.
      const m = /^(Anfangssa[lt]do|Be[lt]astungen|Gutschriften|Sch[lt]usssa[lt]do|Sa[lt]do)(?:CH[FE])?(-?[\d'’]+\.\d{2})/.exec(compact);
      if (m && !txns.length) {
        const key = m[1]!.startsWith("Anf") ? "opening" : m[1]!.startsWith("Be") ? "debit" : m[1]!.startsWith("Gut") ? "credit" : "closing";
        summary[key] ??= rappen(m[2]!);
      }
      continue;
    }

    const cells: Partial<Record<Col, number>> = {};
    const dateWs: Word[] = [];
    const textWs: Word[] = [];
    for (const w of splitDate(joinThousands(line))) {
      // Left of the date column: print marks in the margin.
      if (w.x1 < dateX - 5) continue;
      const amount = rappen(w.text);
      const col = amount === undefined ? undefined : cols.find((c) => Math.abs(c.x1 - w.x1) < 30);
      if (col) cells[col.name] = amount;
      else if (w.x0 < textX - 5 && (isoDate(compactLine(w.text).replace(/\.$/, "")) || !/[A-Za-z]{3}/.test(w.text))) dateWs.push(w);
      else textWs.push(w);
    }
    const date = isoDate(compactLine(text(dateWs)).replace(/\.$/, ""));
    const label = textWs
      .map((w) => despace(w.text))
      .filter((t) => !isoDate(compactLine(t)))
      .join(" ");
    // A mark read from the margin may precede a label; a label may also start in the date column.
    const row = compactLine(label || text(dateWs)).replace(/^[^A-Za-z]+/, "");
    // A second header line, or a row of the balances; a booking's own lines may name any currency.
    if ((opening === undefined || (!date && [ROWS.opening, ROWS.turnover, ROWS.closing].some((r) => r.test(row))) || ROWS.per.test(compact)) && namesForeign(text(line))) foreign++;

    if (ROWS.opening.test(row)) {
      // Repeated as a carry-over on a further page: only the first one opens the account.
      if (opening === undefined && cells.saldo !== undefined) balance = opening = cells.saldo;
      cur = undefined;
    } else if (!date && ROWS.turnover.test(row)) {
      if (cells.debit !== undefined && cells.credit !== undefined) turnovers.push({ debit: cells.debit, credit: cells.credit });
      cur = undefined;
    } else if (!date && ROWS.per.test(compact)) {
      if (cells.debit !== undefined && cells.credit !== undefined) turnovers.push({ debit: cells.debit, credit: cells.credit });
      if (cells.saldo !== undefined) close(cells.saldo);
    } else if (!date && ROWS.closing.test(row)) {
      if (cells.saldo !== undefined) close(row.includes("Lasten") ? -Math.abs(cells.saldo) : cells.saldo);
    } else if (date && (cells.debit !== undefined || cells.credit !== undefined)) {
      const amount = (cells.credit ?? 0) - Math.abs(cells.debit ?? 0);
      balance += amount;
      if (cells.saldo !== undefined && cells.saldo !== balance) balanceErrors++;
      // An interest closing of 0.00 moves no money.
      cur = undefined;
      if (!amount) continue;
      if (closing !== undefined) late++;
      const valueDate = textWs.map((w) => isoDate(compactLine(w.text))).find((d) => d);
      cur = { date, valueDate, amount, currency: "CHF", text: label, details: [], boxes: [box(line)] };
      txns.push(cur);
    } else if (/^(Wirbitten|Freundliche|Ohne)/.test(compact)) {
      inTable = false;
      cur = undefined;
    } else if (cur && label) {
      cur.details.push(label);
      cur.boxes.push(box(line));
    }
  }

  const o = opening ?? 0;
  const c = closing ?? o;
  const credits = sum(txns.filter((t) => t.amount > 0).map((t) => t.amount));
  const debits = -sum(txns.filter((t) => t.amount < 0).map((t) => t.amount));
  const checks: Check[] = [total("opening + bookings = closing", c - o, sum(txns.map((t) => t.amount)), "money")];
  for (const t of turnovers) {
    checks.push(total("credits = turnover", t.credit, credits, "money"), total("debits = turnover", Math.abs(t.debit), debits, "money"));
  }
  if (summary.credit !== undefined) checks.push(total("credits = summary", summary.credit, credits, "money"));
  if (summary.debit !== undefined) checks.push(total("debits = summary", Math.abs(summary.debit), debits, "money"));
  if (summary.opening !== undefined) checks.push(total("summary opening = balance carried forward", summary.opening, o, "money"));
  if (summary.closing !== undefined) checks.push(total("summary closing = closing balance", summary.closing, c, "money"));
  if (!turnovers.length && (summary.credit === undefined || summary.debit === undefined)) checks.push(check("turnover totals found", 1, 0, "count"));
  if (opening === undefined) checks.push(check("opening balance found", 1, 0, "count"));
  if (closing === undefined) checks.push(check("closing balance found", 1, 0, "count"));
  if (balanceErrors) checks.push(check("rows that disagree with their printed balance", 0, balanceErrors, "count"));
  if (closingErrors) checks.push(check("closing balances that disagree", 0, closingErrors, "count"));
  if (late) checks.push(check("bookings after the closing balance", 0, late, "count"));
  // Without a period the statement would cover an unknown range and block later imports.
  if (!periodStart || !periodEnd) checks.push(check("statement period found", 1, 0, "count"));
  else {
    const outside = txns.filter((t) => t.date < periodStart! || t.date > periodEnd!).length;
    if (outside) checks.push(check("bookings outside the period", 0, outside, "count"));
  }
  if (periods.size > 1) checks.push(check("one statement per document", 1, periods.size, "count"));
  checks.push(...francsOnly(foreign));
  // Two IBANs: two accounts in one file, or a payment's own IBAN that cannot be told apart.
  if (ibans.size !== 1) checks.push(check("one account number", 1, ibans.size, "count"));
  return {
    kind: "account",
    account: iban,
    periodStart,
    periodEnd,
    opening: o,
    closing: c,
    txns,
    checks,
    reconciled: checks.every((k) => k.ok),
  };
}

/**
 * The lines above the table, on every page that has one: the bank's letterhead and the account.
 * What stands in or below the table may name any bank, as a payee does.
 */
function letterhead(all: string[][]): string[] {
  return all.flatMap((page) => page.slice(0, Math.max(0, page.findIndex(isTableHeader))));
}

export interface Bank {
  /** The directory and id: "<bank>.kontoauszug". Also the stored kind. */
  kind: string;
  institution: string;
  /** How this bank names itself in its letterhead (spaces removed). */
  mark: RegExp;
  /** A row only this bank's layout has, so that another document of the bank is not claimed. */
  layout: RegExp;
}

/** One bank's parser. Recognised by content only: the files are named by archives and scanners. */
export function bankStatement({ kind, institution, mark, layout }: Bank): Parser {
  function detect({ pdf }: DocInput) {
    if (!pdf) return null;
    const pages = pdf.pages.map((_, i) => rowsOf(pdf.words.filter((w) => w.page === i + 1)).map((l) => compactLine(text(l))));
    const all = pages.flat();
    const table = all.some(isTableHeader) && all.some((l) => ROWS.opening.test(l.replace(/^[^S]*/, "")));
    if (!table || !all.some((l) => layout.test(l)) || !letterhead(pages).some((l) => mark.test(l))) return null;
    return { confidence: 0.9, reason: `${institution} in the letterhead, with its statement table` };
  }
  return {
    id: `${kind}.kontoauszug`,
    kind,
    institution,
    country: "CH",
    docType: "statement",
    detect,
    parse: (doc) => parseKontoauszug(doc.pdf!),
  };
}
