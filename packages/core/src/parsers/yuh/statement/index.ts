import { isCurrency } from "../../../currency";
import { wordLines, type PdfText, type Word } from "../../../pdf";
import { box, check, isoDate, sum, text, total, type Box, type Check, type ParsedStatement, type ParsedTxn } from "../../common";
import type { DocInput, Parser } from "../../contract";

/**
 * Yuh account statement (Kontoauszug, Swissquote Bank AG), in two layouts:
 *
 * - monthly, one currency per document, landscape. Descriptions are centred on the row with the
 *   date and amounts, pages carry a "Saldo Übertrag", and "Neuer Saldo" prints both totals;
 * - overview ("Gesamtübersicht"), every currency in its own section, portrait. Descriptions start on
 *   the row with the amounts, and each section prints opening, totals and closing up front;
 * - the overview's other print ("Dein Kontoauszug"), with headings in mixed case, a column header in
 *   capitals, left-aligned debits and credits, and a row each for the opening and closing balance.
 *
 * Each currency section is a statement of its own, in its currency (CHF, EUR, USD or GBP), with its
 * own printed totals; one that does not add up fails the whole document. Anything on a table page
 * that is not understood fails it too.
 */

/** "1'234.50" in the table, "1,234.50" in an overview's summary. */
function money(s: string): number | undefined {
  if (!/^-?(\d+|\d{1,3}(['’]\d{3})+|\d{1,3}(,\d{3})+)\.\d{2}$/.test(s)) return undefined;
  const [f, c] = s.replace(/[-'’,]/g, "").split(".");
  const v = Number(f) * 100 + Number(c);
  return s.startsWith("-") ? -v : v;
}

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** "1. März 2023" or "01.03.2023". */
function day(s: string): string | undefined {
  const m = /^(\d{1,2})\. (\S+) (\d{4})$/.exec(s);
  if (!m) return isoDate(s);
  const month = MONTHS.indexOf(m[2]!) + 1;
  return month ? `${m[3]}-${String(month).padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : undefined;
}

interface Columns {
  overview: boolean;
  text: number; // left edge of the description
  ref: number;
  debit: number; // right edges
  credit: number;
  saldo: number;
  /** Left edges of debit and credit, where a print aligns them that way. */
  debitLeft: number;
  creditLeft: number;
}

function header(line: Word[]): Columns | undefined {
  const at = (re: RegExp) => line.find((w) => re.test(w.text));
  const [date, info, ref, debit, credit, saldo] = [/^Datum$/i, /^(Art der Kontobewegung|Information)$/i, /^Referenz$/i, /^Belastung$/i, /^Gutschrift$/i, /^Saldo( in [A-Z]{3}| \([A-Z]{3}\))?$/i].map(at);
  if (!date || !info || !ref || !debit || !credit || !saldo) return undefined;
  return { overview: /^information$/i.test(info.text), text: info.x0, ref: ref.x0, debit: debit.x1, credit: credit.x1, saldo: saldo.x1, debitLeft: debit.x0, creditLeft: credit.x0 };
}

interface Cells {
  y: number;
  words: Word[];
  date?: string;
  valuta?: string;
  desc: string;
  debit?: number;
  credit?: number;
  saldo?: number;
  unknown: boolean;
}

function cells(line: Word[], c: Columns): Cells {
  const r: Cells = { y: line[0]!.y1, words: line, desc: "", unknown: false };
  const desc: Word[] = [];
  const amount = (w: Word, s: string) => {
    const v = money(s);
    const col =
      (["debit", "credit", "saldo"] as const).find((k) => Math.abs(w.x1 - c[k]) <= 20) ??
      (["debit", "credit"] as const).find((k) => Math.abs(w.x0 - c[`${k}Left`]) <= 6);
    if (v === undefined || !col || r[col] !== undefined) r.unknown = true;
    else r[col] = v;
  };
  for (const w of line) {
    const d = isoDate(w.text);
    // A credit and the value date can arrive as one item: "12.50 01.02.2023".
    const merged = /^(\S+) (\d{2}\.\d{2}\.\d{4})$/.exec(w.text);
    if (d && w.x0 < c.text - 10) r.date = d;
    else if (w.x0 >= c.text - 3 && w.x0 < c.ref - 15) desc.push(w);
    else if (/^[A-Z]{0,2}\d+$/.test(w.text) && Math.abs(w.x0 - c.ref) <= 12) continue; // the booking reference
    else if (d && w.x0 > c.credit && !r.valuta) r.valuta = d;
    else if (merged && w.x0 > c.debit && !r.valuta && r.credit === undefined && money(merged[1]!) !== undefined) {
      r.credit = money(merged[1]!);
      r.valuta = isoDate(merged[2]!);
    } else amount(w, w.text);
  }
  r.desc = text(desc);
  return r;
}

/** One row of the table: the line with date and amounts, and the lines of its description. */
interface Row {
  num: Cells;
  lines: Cells[];
}

const descOnly = (l: Cells) => !!l.desc && !l.date && !l.valuta && !l.unknown && l.debit === undefined && l.credit === undefined && l.saldo === undefined;
const near = (a: number, b: number) => Math.abs(a - b) <= 1.5;

/**
 * Group one page's table lines into rows. Returns undefined when a description line cannot be given
 * to exactly one row: a wrong merchant is worse than a statement in review.
 */
function rows(lines: Cells[], overview: boolean): Row[] | undefined {
  const out: Row[] = [];
  let i = 0;
  while (i < lines.length) {
    const above: Cells[] = [];
    while (i < lines.length && descOnly(lines[i]!)) above.push(lines[i++]!);
    const num = lines[i++];
    if (!num?.date) return undefined;
    const below: Cells[] = [];
    if (overview) {
      if (above.length || !num.desc) return undefined;
      let y = num.y;
      while (i < lines.length && descOnly(lines[i]!) && lines[i]!.y - y <= 10.5) y = (below.push(lines[i]!), lines[i++]!.y);
    } else {
      // Centred: as many lines below as above, ten points apart, five more from a row without text of its own.
      const first = num.desc ? 10 : 5;
      const k = above.length;
      if (!num.desc && !k) return undefined;
      if (above.some((l, j) => !near(num.y - l.y, first + 10 * (k - 1 - j)))) return undefined;
      for (let j = 0; j < k; j++) {
        const l = lines[i++];
        if (!l || !descOnly(l) || !near(l.y - num.y, first + 10 * j)) return undefined;
        below.push(l);
      }
    }
    out.push({ num, lines: [...above, ...(num.desc ? [num] : []), ...below] });
  }
  return out;
}

/** Read by a hint rule in categories.ts. */
const EXCHANGE = "Yuh Währungstausch";

const IBAN = /\s+[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,}.*$/;

/** The booking text is who or what the money was for; the kind of movement goes to the details. */
function describe(lines: string[]): { text: string; details: string[]; categoryHint?: string } {
  const all = lines.join(" ").replace(/\s+/g, " ").trim();
  // A bank payment: "Zahlung an", the payee, their IBAN and bank.
  const payment = /^Zahlung an (.+)$/.exec(all);
  if (payment) return { text: payment[1]!.replace(IBAN, "") || payment[1]!, details: ["Zahlung an", payment[1]!] };
  const card = /^Zahlung mit Debitkarte - (?:\*{4} ?\d{4} - )?(.+)$/.exec(all);
  if (card) return { text: card[1]!, details: ["Zahlung mit Debitkarte"] };
  const twint = /^Transfer - (TWINT booking id [^-]+) - (.+)$/.exec(all);
  if (twint) return { text: twint[2]!, details: ["Transfer", twint[1]!] };
  const transfer = /^Transfer - (.+)$/.exec(all);
  if (transfer) return { text: transfer[1]!.replace(IBAN, "") || transfer[1]!, details: ["Transfer", transfer[1]!] };
  // Securities ("Kauf - 0.5 …", "Verkauf - …", "Dividende - …") and anything else stay as printed: the
  // seed rules file them by these first words. A transfer that names nobody moved money between
  // the account's own currencies.
  return { text: all, details: [], ...(all === "Transfer" && { categoryHint: EXCHANGE }) };
}

interface Section {
  currency: string;
  opening?: number;
  closing?: number;
  /** The closing balance printed a second time (an overview's summary, then its "Total" line). */
  closingAgain?: number;
  debits?: number;
  credits?: number;
  txns: ParsedTxn[];
  balanceBreaks: number;
  carryBreaks: number;
  done: boolean;
  /** Table pages read, the balance after the last row, and the "Saldo Übertrag" at the last page's foot. */
  pages: number;
  running?: number;
  carried?: number;
}

const section = (currency: string): Section => ({ currency, txns: [], balanceBreaks: 0, carryBreaks: 0, done: false, pages: 0 });

function checksOf(s: Section, overview: boolean): Check[] {
  const inn = sum(s.txns.filter((t) => t.amount > 0).map((t) => t.amount));
  const out = -sum(s.txns.filter((t) => t.amount < 0).map((t) => t.amount));
  const found = s.done && s.opening !== undefined && s.closing !== undefined && s.debits !== undefined && s.credits !== undefined;
  return [
    check("opening balance, totals and closing balance found", 1, found ? 1 : 0, "count"),
    total("opening + bookings = closing", (s.closing ?? 0) - (s.opening ?? 0), inn - out, "money"),
    total("debits = Total Belastung", s.debits ?? 0, out, "money"),
    total("credits = Total Gutschrift", s.credits ?? 0, inn, "money"),
    ...(overview ? [total("both closing balances agree", s.closing ?? 0, s.closingAgain ?? 0, "money")] : []),
    check("rows whose balance does not follow", 0, s.balanceBreaks, "count"),
    check("page carry-overs that do not match", 0, s.carryBreaks, "count"),
  ];
}

export function parseYuh(pdf: PdfText): ParsedStatement {
  const all = wordLines(pdf.words);
  const pages = pdf.pages.length;
  let account = "";
  let currency = "";
  let periodStart: string | undefined;
  let periodEnd: string | undefined;
  const accounts = new Set<string>();
  const periods = new Set<string>();
  const sections: Section[] = [];
  let cur: Section | undefined;
  let overview = false;
  let unread = 0;
  let pageNumbers = 0;
  /** Page 1 of an overview lists every currency's closing balance. */
  let listed: Map<string, number> | undefined;

  for (let page = 1; page <= pages; page++) {
    let cols: Columns | undefined;
    let table: Cells[] = [];
    let carryIn: number | undefined;
    let carryOut: number | undefined;
    let ends: (() => void) | undefined;
    /** Lines from here to the foot of the page are the bank's small print. */
    let closed = false;
    for (const line of all.filter((l) => l[0]!.page === page)) {
      const lt = text(line);
      const seite = /(?:^| )Seite (\d+) \/ (\d+)(?: |$)/.exec(lt);
      if (seite && Number(seite[1]) === page && Number(seite[2]) === pages) pageNumbers++;
      // The page's footer; nothing below belongs to the table.
      if (/^(Die Bankdienstleistungen für Yuh|Die vorliegende Benachrichtigung)/.test(lt)) closed = true;
      if (closed) continue;

      const iban = /(?:^Konto Nr\.|^Konto|IBAN ?:) ?(CH\d{2}(?: ?[A-Z0-9]){17})(?: |$)/.exec(lt);
      if (iban) accounts.add((account = iban[1]!.replace(/ /g, "")));
      const title = /^Kontoauszug vom (.+?) bis (.+)$/.exec(lt);
      if (title) {
        [periodStart, periodEnd] = [day(title[1]!), day(title[2]!)];
        periods.add(`${periodStart} ${periodEnd}`);
      }
      // The page header repeats the period: "Vom … bis …", or one line for each.
      const repeated = !cols && line[0]!.x0 > 400 ? /^(Vom|Bis) (.+?)(?: bis (.+))?$/.exec(lt) : null;
      if (repeated) {
        const [from, to] = repeated[1] === "Vom" ? [repeated[2], repeated[3]] : [undefined, repeated[2]];
        if ((from && day(from) !== periodStart) || (to && day(to) !== periodEnd)) unread++;
      }
      const cover = /^Währung ([A-Z]{3})$/.exec(lt);
      if (cover && page === 1) currency = cover[1]!;

      if (page === 1 && lt === "Endsaldo aufgeteilt auf alle Währungen") listed = new Map();
      if (page === 1 && listed && /^(-?[\d'’,]+\.\d{2} [A-Z]{3}( |$))+$/.test(lt))
        for (const [, v, code] of lt.matchAll(/(\S+) ([A-Z]{3})/g)) listed.set(code!, money(v!) ?? NaN);

      const sec = /^(?:KONTOAUSZUG|Kontoauszug) in ([A-Z]{3})$/.exec(lt);
      if (sec) {
        overview = true;
        sections.push((cur = section(sec[1]!)));
        cols = undefined;
        continue;
      }
      // An overview prints each section's figures above its table.
      const figure = /^(Saldo per \d{2}\.\d{2}\.\d{4}|Total [Bb]elastung|Total [Gg]utschrift) (\S+)(?: ([A-Z]{3}))?$/.exec(lt);
      if (figure && !cols) {
        const v = money(figure[2]!);
        if (v === undefined || !cur || !overview || (figure[3] && figure[3] !== cur.currency)) {
          // A monthly statement's opening balance is a table line, below its header.
          unread++;
        } else if (/belastung/i.test(figure[1]!)) cur.debits = v;
        else if (/gutschrift/i.test(figure[1]!)) cur.credits = v;
        else if (cur.opening === undefined) cur.opening = v;
        else cur.closing = v;
        continue;
      }

      const h = header(line);
      if (h) {
        if (cols || (h.overview ? !cur : overview)) unread++;
        cols = h;
        if (!h.overview && !cur) sections.push((cur = section(/Saldo in ([A-Z]{3})/.exec(lt)?.[1] ?? "")));
        continue;
      }
      if (!cols) {
        // A booking row outside a table would be lost silently.
        if (/^\d{2}\.\d{2}\.\d{4} .*\d\.\d{2}$/.test(lt)) unread++;
        continue;
      }
      if (cols.overview && lt === "datum") continue; // the header's second line

      const c = cells(line, cols);
      const at = cur!;
      const balance = /^Saldo per \d{2}\.\d{2}\.\d{4}$/.test(c.desc);
      if (!cols.overview && !c.date && balance && c.saldo !== undefined && at.opening === undefined && !table.length) {
        at.opening = c.saldo;
      } else if (!cols.overview && !c.date && c.desc === "Saldo Übertrag" && c.saldo !== undefined) {
        if (!table.length && carryIn === undefined) carryIn = c.saldo;
        else {
          carryOut = c.saldo;
          closed = true;
        }
      } else if (!cols.overview && c.desc === "Neuer Saldo" && c.saldo !== undefined) {
        ends = () => {
          at.closing = c.saldo;
          at.debits = c.debit ?? 0;
          at.credits = c.credit ?? 0;
          at.done = true;
        };
        closed = true;
      } else if (cols.overview && c.date && c.desc === "Anfangsbestand" && c.saldo !== undefined && c.debit === undefined && c.credit === undefined) {
        // The opening balance as a row of its own: it repeats the summary's.
        if (table.length || at.pages || c.saldo !== at.opening) unread++;
      } else if (cols.overview && c.date && c.desc === "Schlussbilanz" && c.saldo !== undefined && c.debit === undefined && c.credit === undefined) {
        ends = () => {
          at.closingAgain = c.saldo;
          at.done = true;
        };
        closed = true;
      } else if (cols.overview && at.debits === 0 && at.credits === 0 && c.saldo === 0 && !c.date && !c.desc && !c.unknown && c.debit === undefined && c.credit === undefined) {
        // A section without bookings prints a zero of its own between its two balances.
        continue;
      } else if (cols.overview && lt.startsWith(`Total ${at.currency} `)) {
        const v = money(line.at(-1)!.text);
        ends = () => {
          at.closingAgain = v;
          at.done = true;
        };
        closed = true;
      } else table.push(c);
    }
    if (!cols) continue;

    const s = cur!;
    const found = rows(table, cols.overview);
    if (!found || s.done) unread++;
    // A monthly page that continues a table starts with the balance the last one ended on.
    if (!cols.overview && (s.pages ? s.carried === undefined || carryIn !== s.carried : carryIn !== undefined)) s.carryBreaks++;
    let running = s.pages ? s.running : s.opening;
    for (const { num, lines } of found ?? []) {
      const amount = (num.credit ?? 0) - (num.debit ?? 0);
      // No reference is required: interest ("Habenzinsen") has none.
      if (!num.valuta || (num.debit === undefined) === (num.credit === undefined) || (num.debit ?? 0) < 0 || (num.credit ?? 0) < 0) unread++;
      if (running === undefined || num.saldo !== running + amount) s.balanceBreaks++;
      running = num.saldo;
      const boxes: Box[] = lines.includes(num) ? lines.map((l) => box(l.words)) : [box(num.words), ...lines.map((l) => box(l.words))];
      s.txns.push({ date: num.date!, valueDate: num.valuta, amount, currency: isCurrency(s.currency) ? s.currency : "CHF", ...describe(lines.map((l) => l.desc)), boxes });
    }
    s.running = running;
    s.carried = carryOut;
    s.pages++;
    if (carryOut !== undefined && carryOut !== running) s.carryBreaks++;
    ends?.();
  }

  // The francs come first: their figures are the ones shown for the document.
  const main = sections.find((s) => s.currency === "CHF") ?? sections[0] ?? section("");
  const rest = sections.filter((s) => s !== main);
  const codes = sections.map((s) => s.currency);
  const oneEach = codes.every(isCurrency) && new Set(codes).size === codes.length;
  // A monthly statement is one currency, named on its cover and above its balance column.
  const named = overview ? codes.length > 0 : codes.length === 1 && codes[0] === currency;
  const checks = [
    check("each currency section in its own supported currency", 1, oneEach && named ? 1 : 0, "count"),
    ...checksOf(main, overview),
    // Named by currency; a gap in any section means a misread document.
    ...rest.flatMap((s) => checksOf(s, overview).map((k): Check => ({ ...k, kind: "field", name: `${s.currency}: ${k.name}` }))),
    ...(listed
      ? [check("closing balances that differ from page 1", 0, sections.filter((s) => listed.get(s.currency) !== s.closing).length + Math.abs(listed.size - sections.length), "count")]
      : []),
    check("pages numbered and complete", pages, pageNumbers, "count"),
    check("one account per document", 1, accounts.size, "count"),
    check("one period per document", 1, periods.size === 1 && periodStart && periodEnd ? 1 : 0, "count"),
    check("lines that could not be read", 0, unread, "count"),
    check("bookings outside the period", 0, sections.flatMap((s) => s.txns).filter((t) => !periodStart || !periodEnd || t.date < periodStart || t.date > periodEnd).length, "count"),
  ];
  const reconciled = checks.every((k) => k.ok);
  const statementOf = (s: Section): ParsedStatement => ({
    kind: "account",
    account,
    // Absent means CHF.
    ...(isCurrency(s.currency) && s.currency !== "CHF" ? { currency: s.currency } : {}),
    periodStart,
    periodEnd,
    opening: s.opening ?? 0,
    closing: s.closing ?? 0,
    txns: s.txns,
    checks: [],
    reconciled,
    ...(!s.txns.length && s.opening === 0 && s.closing === 0 ? { coverageOnly: true } : {}),
  });
  return { ...statementOf(main), checks, ...(rest.length ? { others: rest.map(statementOf) } : {}) };
}

export const parser: Parser = {
  id: "yuh.statement",
  kind: "yuh",
  institution: "Yuh",
  country: "CH",
  docType: "statement",
  // The bank's footer and the title together are as clear as a file name; files get renamed.
  detect: ({ name, pdf }: DocInput) => {
    const page1 = wordLines(pdf?.words.filter((w) => w.page === 1) ?? []).map(text);
    // One print names the bank in its footer; the other only its "Yuh-Konten" there.
    if (page1.some((l) => l.startsWith("Kontoauszug vom ")) && page1.some((l) => l.startsWith("Die Bankdienstleistungen für Yuh") || l.includes("für Yuh-Konten"))) return { confidence: 0.9, reason: "title and bank on page 1" };
    return name.replace(/^.*\//, "").startsWith("CP_REL") ? { confidence: 0.6, reason: "file name" } : null;
  },
  parse: (doc) => parseYuh(doc.pdf!),
};
