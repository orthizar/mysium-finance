import type { Currency } from "../currency";
import type { Word } from "../pdf";

export interface Box {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A booking as parsed, amounts in Rappen; negative = money out. */
export interface ParsedTxn {
  date: string; // ISO booking date
  valueDate?: string;
  purchaseDate?: string;
  amount: number;
  currency: Currency;
  text: string;
  details: string[];
  categoryHint?: string;
  foreign?: { currency: string; amount: number; rate?: number; fee?: number };
  boxes: Box[];
}

/** What `expected` and `actual` are: money in integer Rappen, or a plain number (a count, or a 0/1 flag). */
export type Unit = "money" | "count";

export interface Check {
  name: string;
  expected: number;
  actual: number;
  unit: Unit;
  ok: boolean;
  /** "total" ties the parsed items to a figure the document prints; absent means "field". */
  kind?: "total" | "field";
  /** Only the issuer's own documented rounding. `rappen` is the accepted |expected - actual|. */
  tolerance?: { rappen: number; reason: string };
}

export interface ParsedStatement {
  kind: "account" | "card";
  /** A single-booking confirmation (Buchungsnachweis), not a statement. */
  proof?: boolean;
  account: string;
  /** What the account and every booking are in; absent means CHF. */
  currency?: Currency;
  periodStart?: string;
  periodEnd?: string;
  opening: number;
  closing: number;
  txns: ParsedTxn[];
  checks: Check[];
  reconciled: boolean;
  /**
   * No movement and zero balances (a currency an overview lists but never used): no account is
   * opened for it; where the account exists, the statement still says what its days hold.
   */
  coverageOnly?: true;
  /**
   * The same document's statements in other currencies. The first statement's checks and verdict
   * are the whole document's: these carry none of their own and book only when it reconciles.
   */
  others?: ParsedStatement[];
}

export const DATE = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/;

export function isoDate(s: string): string | undefined {
  const m = DATE.exec(s.replace(/\s+/g, ""));
  if (!m) return undefined;
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2]}-${m[1]}`;
}

/** "1'234.50", "1 234.50", "-200.00" → Rappen. */
export function rappen(s: string): number | undefined {
  const t = s.replace(/['’\s]/g, "");
  if (!/^-?\d+\.\d{2}$/.test(t)) return undefined;
  const neg = t.startsWith("-");
  const [f, c] = t.replace("-", "").split(".");
  const v = Number(f) * 100 + Number(c);
  return neg ? -v : v;
}

export const box = (ws: Word[]): Box => ({
  page: ws[0]!.page,
  x0: Math.min(...ws.map((w) => w.x0)),
  y0: Math.min(...ws.map((w) => w.y0)),
  x1: Math.max(...ws.map((w) => w.x1)),
  y1: Math.max(...ws.map((w) => w.y1)),
});

export const text = (ws: Word[]) => ws.map((w) => w.text).join(" ").replace(/\s+/g, " ").trim();

export const check = (name: string, expected: number, actual: number, unit: Unit): Check => ({
  name,
  expected,
  actual,
  unit,
  ok: expected === actual,
});

/** A check against a figure the document itself prints. The host requires one (host.ts). */
export const total = (name: string, expected: number, actual: number, unit: Unit): Check => ({ ...check(name, expected, actual, unit), kind: "total" });

const CODES = "EUR|USD|GBP|JPY|CAD|AUD|NZD|SEK|NOK|DKK|PLN|CZK|HUF|CNY|HKD|SGD|ZAR|TRY|THB|MXN|AED";
const FOREIGN = new RegExp(`(?<![A-Za-z])(${CODES})(?![A-Za-z])|[€£]`);
/** The same where a scan letter-spaced the line or glued the code to its label ("SaldoEUR", "E U R - K o n t o"). */
const GLUED = new RegExp(`(?:Sa[lt]do|Währung|Gutschrift|Belastung|Lastschrift|Konto)(?:in)?[(:-]?(?:${CODES})|(?:${CODES})-?Konto`);

/** Whether a heading, title or balance line names another currency than francs. Never ask it of a booking's text. */
export const namesForeign = (line: string) => FOREIGN.test(line) || GLUED.test(line.replace(/\s/g, ""));

/** For a parser that reads francs only: another currency's statement must not be booked as francs. */
export const francsOnly = (named: number): Check[] => (named ? [check("no currency but francs named", 0, named, "count")] : []);

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** An investment event from a fund document. Units and prices are decimals; money is Rappen. */
export interface ParsedTrade {
  kind: "buy" | "sell" | "reinvest" | "distribution" | "fee";
  date: string;
  isin?: string;
  name?: string;
  units?: number;
  price?: number;
  /** The same as exact decimal strings, where a float would lose places (crypto); they win. */
  exactUnits?: string;
  exactPrice?: string;
  /** What price and amounts are in; absent means CHF. Stored as it is, converted when read. */
  currency?: Currency;
  /** Tells apart trades that are otherwise alike (a time of day); part of the dedupe key. */
  ref?: string;
  gross: number;
  commission: number;
  tax: number;
  /** Cash effect on the account: negative = debited. */
  total: number;
  box?: Box;
}

/** A cost paid on an investment, in positive Rappen. Reporting detail only, never a booking. */
export interface ParsedFee {
  kind: "commission" | "custody";
  date: string;
  isin?: string;
  amount: number;
}

/** The fees a trade carries: a buy's commission, or a custody-fee document's total. */
export function feesOf(t: ParsedTrade): ParsedFee[] {
  if (t.kind === "fee") return t.gross > 0 ? [{ kind: "custody", date: t.date, amount: t.gross }] : [];
  return t.commission > 0 ? [{ kind: "commission", date: t.date, isin: t.isin, amount: t.commission }] : [];
}

export interface ParsedHolding {
  date: string;
  isin: string;
  name: string;
  currency: string;
  units: number;
  price: number;
  value: number;
  /** Depot number, when one document covers several depots; else the document's `account`. */
  account?: string;
  box?: Box;
}

export interface ParsedQuantity {
  date: string;
  isin: string;
  name: string;
  /** An exact decimal. */
  units: string;
}

/**
 * A document whose money movement is already a booking in the monthly account
 * statement (interest closings, fund trades, payment confirmations). It is
 * kept as evidence and for its detail (trades, holdings), never as a booking,
 * or the money would count twice.
 */
export interface ParsedEvidence {
  kind: "evidence";
  doc: string;
  date?: string;
  account?: string;
  fields: Record<string, number | string>;
  trades: ParsedTrade[];
  holdings: ParsedHolding[];
  /** Quantities held that the document states no value for (an export): valued by the price sources. */
  quantities?: ParsedQuantity[];
  /** An e-tax statement: its holdings are kept beside a bank's own and counted instead of them. */
  taxStatement?: boolean;
  boxes: { label: string; box: Box }[];
  checks: Check[];
  reconciled: boolean;
  /** Evidence has no bookings; the field keeps callers uniform. */
  txns: [];
}

export type ParsedDoc = ParsedStatement | ParsedEvidence;

/**
 * "6 144.13" arrives as two words and "1 234 567.89" as three: the thousands gap is wider
 * than a word gap. A middle group ("234") is joined only when the run ends in a group with
 * decimals, so whole numbers that merely stand close together stay apart.
 */
export function joinThousands(line: Word[]): Word[] {
  const near = (a: Word, b: Word) => b.x0 - a.x1 < 8;
  // Does the run of near words starting at i end in a group with decimals? Filled right to
  // left so each word is looked at once: a scan per word was quadratic on a long run of "123".
  const ends: boolean[] = new Array(line.length).fill(false);
  for (let j = line.length - 2; j >= 0; j--) {
    if (!near(line[j]!, line[j + 1]!)) continue;
    const next = line[j + 1]!.text;
    ends[j] = /^\d{3}[.\s]/.test(next) || (/^\d{3}$/.test(next) && ends[j + 1]!);
  }
  const endsInDecimals = (i: number): boolean => ends[i]!;
  const out: Word[] = [];
  let open = false; // the last word is a joined run that still lacks its decimals
  line.forEach((w, i) => {
    const last = out.at(-1);
    const head = last && (open || /^-?\d{1,3}$/.test(last.text)) && near(last, w);
    const middle = /^\d{3}$/.test(w.text) && endsInDecimals(i);
    if (head && (middle || /^\d{3}[.\s]/.test(w.text))) {
      out[out.length - 1] = { ...last, text: last.text + w.text, x1: w.x1 };
      open = middle;
    } else {
      out.push(w);
      open = false;
    }
  });
  return out;
}

/** A plain decimal ("0.542", "1'234.5", "9,5") → number, else undefined. */
export function decimal(s: string): number | undefined {
  const t = s.replace(/['’\s]/g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
}

/** Amounts (two decimals) on a line, left to right, after joining thousands. */
export const amounts = (line: Word[]) =>
  joinThousands(line)
    .map((w) => ({ w, r: rappen(w.text) }))
    .filter((a): a is { w: Word; r: number } => a.r !== undefined);

/** The rightmost amount on a line. */
export const lastAmount = (line: Word[]) => amounts(line).at(-1)?.r;

/** Units × price equals the stated value within what the printed precision allows. */
export function closeEnough(units: number, price: number, valueRappen: number, unitsDp = 3, priceDp = 2) {
  const tol = Math.ceil((price * 0.5 * 10 ** -unitsDp + units * 0.5 * 10 ** -priceDp) * 100) + 1;
  return Math.abs(Math.round(units * price * 100) - valueRappen) <= tol;
}

export function evidence(doc: string, checks: Check[], rest: Partial<ParsedEvidence> = {}): ParsedEvidence {
  return {
    kind: "evidence",
    doc,
    fields: {},
    trades: [],
    holdings: [],
    boxes: [],
    ...rest,
    checks,
    reconciled: checks.every((c) => c.ok),
    txns: [],
  };
}
