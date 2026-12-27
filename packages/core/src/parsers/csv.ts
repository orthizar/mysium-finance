import { CURRENCIES, isCurrency, type Currency } from "../currency";
import { check, total, type Check, type ParsedStatement, type ParsedTxn } from "./common";
import type { Parser } from "./contract";

/**
 * A bank's CSV export described as data. Plain JSON, so it can live in a file
 * next to the export and be reviewed without reading code.
 *
 * Exports without a running balance column are rejected on purpose: without it
 * nothing independent gates the bookings. Request an export with balances, or
 * use the bank's PDF statement or camt.053.
 */
export interface CsvMapping {
  /** Mapping name, for example the bank and export type. */
  name: string;
  /**
   * Account label stored on the statement. One mapping serves one account:
   * the label comes from the mapping, not from the file. Set `accountAnchor`
   * so the file itself confirms it (an export of another account then fails).
   */
  account: string;
  /** Cell outside the booking rows holding the account label (compared without whitespace). */
  accountAnchor?: { line: number; column: number };
  /**
   * Currency of the export, which the file is taken to be in: one mapping, one currency. Default
   * "CHF". Two mappings that differ only in this both match the same file, so the upload has to pick.
   */
  currency?: Currency;
  /** A cell outside the booking rows that states the file's currency; it must name the mapping's. */
  currencyAnchor?: { line: number; column: number };
  delimiter?: string; // default ","
  /**
   * Records to skip before the header row. A record is one CSV record: a
   * quoted field holding a newline stays one record, a blank line counts as
   * one record. Trailing blank lines at the end of the file are ignored.
   */
  skipLines?: number; // default 0
  /** Columns by header name (header: true) or zero-based index (header: false). */
  header?: boolean; // default true
  columns: {
    date: string | number;
    valueDate?: string | number;
    /** One or more columns joined with a space to form the booking text. */
    text: (string | number)[];
    /** Amount column, unless `sign` is "unsigned" and `debit` and `credit` are given. */
    amount?: string | number;
    debit?: string | number;
    credit?: string | number;
    /** Running balance after each row. Required: it is the document's own total. */
    balance: string | number;
    /** A column stating each row's currency; every row must name the mapping's. */
    currency?: string | number;
  };
  /** Date pattern built from DD, MM, YYYY, YY, for example "DD.MM.YYYY". */
  dateFormat: string;
  /** Separators of amounts. Money must have exactly two decimals. */
  number: { thousands?: string; decimal: string };
  /**
   * `signed`: the amount column is negative for money out.
   * `inverted`: it is positive for money out (some card exports).
   * `unsigned`: separate debit and credit columns, both positive.
   */
  sign: "signed" | "inverted" | "unsigned";
  /**
   * Independent anchors: the statement's own opening and closing balance,
   * read from a cell outside the booking rows. `line` counts CSV records
   * (see `skipLines`) from the top (0-based) or, when negative, from the bottom
   * (-1 is the last record). An anchor must lie in the skipped records
   * (0 <= line < skipLines) or in the footer (line < 0 and -line <= footerLines);
   * an anchor on a booking row would let a cut-off file reconcile.
   * Both are required: with one anchor, a file cut at the other end would still reconcile.
   */
  openingBalance: { line: number; column: number };
  closingBalance: { line: number; column: number };
  /** Trailing lines that are not bookings (totals, closing balance). */
  footerLines?: number; // default 0
  /** Row order of the export; reconciliation walks it chronologically. */
  order: "oldest-first" | "newest-first";
}

/** Whether the file itself says what currency it is in, as far as this mapping reads it. */
export const statesCurrency = (m: CsvMapping) => !!m.currencyAnchor || m.columns.currency !== undefined;

/** The account as the PDF parsers store it: no whitespace, upper case. Used for every store and compare. */
export const normaliseAccount = (a: string) => a.replace(/\s+/g, "").toUpperCase();

/** A mapping reduced to its known fields (a stored mapping never carries unknown keys). */
export function cleanMapping(m: CsvMapping): CsvMapping {
  const cell = (a?: { line: number; column: number }) => (a ? { line: a.line, column: a.column } : undefined);
  const c = m.columns;
  const out: CsvMapping = {
    name: m.name.trim(),
    account: normaliseAccount(m.account),
    columns: { date: c.date, text: [...c.text], balance: c.balance },
    dateFormat: m.dateFormat,
    number: { decimal: m.number.decimal, ...(m.number.thousands !== undefined ? { thousands: m.number.thousands } : {}) },
    sign: m.sign,
    openingBalance: cell(m.openingBalance)!,
    closingBalance: cell(m.closingBalance)!,
    order: m.order,
  };
  for (const k of ["valueDate", "amount", "debit", "credit", "currency"] as const) if (c[k] !== undefined) (out.columns as unknown as Record<string, unknown>)[k] = c[k];
  if (m.accountAnchor) out.accountAnchor = cell(m.accountAnchor);
  if (m.currency) out.currency = m.currency;
  if (m.currencyAnchor) out.currencyAnchor = cell(m.currencyAnchor);
  if (m.delimiter !== undefined) out.delimiter = m.delimiter;
  if (m.skipLines !== undefined) out.skipLines = m.skipLines;
  if (m.footerLines !== undefined) out.footerLines = m.footerLines;
  if (m.header !== undefined) out.header = m.header;
  return out;
}

/**
 * RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. One entry
 * per record, blank lines included (so record numbers match the file), except
 * that trailing blank records are dropped.
 */
export function parseCsvRows(src: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let start = true; // at the first character of a field: only here may a quote open a quoted field
  const s = src.replace(/^\uFEFF/, "");
  const endField = () => {
    row.push(field);
    field = "";
    start = true;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && start) {
      quoted = true;
      start = false;
    } else if (c === delimiter) endField();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      endField();
      rows.push(row);
      row = [];
    } else {
      field += c; // a quote inside an unquoted field is a literal character
      start = false;
    }
  }
  // A file that ends inside a quoted field was cut off; the rest would be swallowed into one cell.
  if (quoted) throw new Error("unterminated quoted field (file cut off?)");
  endField();
  rows.push(row);
  while (rows.length && isBlank(rows.at(-1)!)) rows.pop();
  return rows;
}

/**
 * Decode an export's bytes: UTF-16 by its BOM, else UTF-8, else Windows-1252
 * (common for bank exports; only booking texts can differ, amounts are ASCII).
 */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const isBlank = (r: string[]) => r.every((f) => f.trim() === "");

/**
 * An amount with exactly two decimals in the mapping's number format, as Rappen.
 * Thousands separators must group by three ("1'234.50", never "1'23.50" or "12'34'56.00"),
 * so a misread separator cannot silently change an amount by a factor of ten or more.
 */
export function csvRappen(s: string, fmt: CsvMapping["number"]): number | undefined {
  let t = s.trim().replace(/^([+-])\s+/, "$1");
  const sign = /^[+-]/.test(t) ? t[0] : "";
  t = t.slice(sign.length);
  const at = t.lastIndexOf(fmt.decimal);
  if (at < 0) return undefined;
  const frac = t.slice(at + 1);
  const whole = t.slice(0, at);
  if (!/^\d{2}$/.test(frac)) return undefined;
  const th = fmt.thousands ?? "";
  let digits: string;
  if (/^\d+$/.test(whole)) digits = whole;
  else if (th.trim() || th.length) {
    // Apostrophe variants and (narrow) no-break spaces are interchangeable in exports.
    const cls = (c: string) => (c === "'" || c === "\u2019" ? "['\u2019]" : /\s/.test(c) ? "[ \u00a0\u202f]" : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const sep = [...th].map(cls).join("");
    if (!new RegExp(`^\\d{1,3}(?:${sep}\\d{3})+$`).test(whole)) return undefined;
    digits = whole.replace(new RegExp(sep, "g"), "");
  } else return undefined;
  const v = Number(digits) * 100 + Number(frac);
  if (!Number.isSafeInteger(v)) return undefined;
  return sign === "-" && v !== 0 ? -v : v;
}

/** An ISO date from a DD/MM/YYYY style pattern; undefined when it does not match or is not a real date. */
export function csvDate(s: string, format: string): string | undefined {
  const parts: string[] = [];
  const re = new RegExp(
    "^" +
      format
        .replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")
        .replace(/YYYY|YY|MM|DD/g, (t) => {
          parts.push(t);
          return `(\\d{${t.length}})`;
        }) +
      "$",
  );
  const m = re.exec(s.trim());
  if (!m) return undefined;
  const get = (t: string) => (parts.includes(t) ? m[parts.indexOf(t) + 1] : undefined);
  const yy = get("YY");
  // Sliding window: a two-digit year never lands in the future.
  const thisYY = new Date().getUTCFullYear() % 100;
  const y = get("YYYY") ?? (yy ? `${Number(yy) > thisYY ? 19 : 20}${yy}` : undefined);
  const mo = get("MM");
  const d = get("DD");
  if (!y || !mo || !d) return undefined;
  const iso = `${y}-${mo}-${d}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : undefined;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isCol = (v: unknown) => (typeof v === "string" && v !== "") || (isInt(v) && v >= 0);
const isCell = (v: unknown) => {
  const a = v as { line?: unknown; column?: unknown } | null;
  return !!a && typeof a === "object" && isInt(a.line) && isInt(a.column) && a.column >= 0;
};

/** Runtime check of a mapping, which usually comes from a JSON file. Returns the first problem. */
export function validateMapping(input: unknown): string | undefined {
  const m = input as Partial<CsvMapping> | null;
  if (!m || typeof m !== "object") return "mapping must be an object";
  if (typeof m.name !== "string" || typeof m.account !== "string") return "name and account must be strings";
  if (normaliseAccount(m.account) === "") return "account must not be empty";
  if (JSON.stringify(m).length > 8192) return "mapping larger than 8 KB";
  const c = m.columns;
  if (!c || typeof c !== "object") return "columns are required";
  if (!isCol(c.date) || !isCol(c.balance)) return "date and balance columns are required (header name or non-negative index)";
  if (!Array.isArray(c.text) || !c.text.length || !c.text.every(isCol)) return "text must be a non-empty array of header names or indexes";
  for (const k of ["valueDate", "amount", "debit", "credit", "currency"] as const) if (c[k] !== undefined && !isCol(c[k])) return `${k} must be a header name or non-negative index`;
  if (m.sign === "unsigned") {
    if (c.debit === undefined || c.credit === undefined) return "unsigned needs debit and credit columns";
  } else if (m.sign === "signed" || m.sign === "inverted") {
    if (c.amount === undefined) return "signed and inverted need an amount column";
  } else return "sign must be signed, inverted or unsigned";
  if (typeof m.dateFormat !== "string" || !/YY/.test(m.dateFormat) || !m.dateFormat.includes("MM") || !m.dateFormat.includes("DD")) return "dateFormat needs DD, MM and YYYY or YY";
  if (m.order !== "oldest-first" && m.order !== "newest-first") return "order must be oldest-first or newest-first";
  if (m.delimiter !== undefined && (typeof m.delimiter !== "string" || m.delimiter.length !== 1 || /["\r\n]/.test(m.delimiter))) return "delimiter must be one character, not a quote or a line break";
  if (m.header !== undefined && typeof m.header !== "boolean") return "header must be a boolean";
  for (const k of ["skipLines", "footerLines"] as const) if (m[k] !== undefined && !(isInt(m[k]) && m[k]! >= 0)) return `${k} must be a non-negative integer`;
  const n = m.number;
  if (!n || typeof n !== "object" || typeof n.decimal !== "string" || n.decimal.length !== 1) return "number.decimal must be one character";
  if (n.thousands !== undefined && typeof n.thousands !== "string") return "number.thousands must be a string";
  if (/\d/.test(n.decimal) || /\d/.test(n.thousands ?? "")) return "number separators must not be digits";
  if (n.thousands === n.decimal) return "number.thousands and number.decimal must differ";
  if (m.currency !== undefined && !isCurrency(m.currency)) return `currency must be one of ${CURRENCIES.join(", ")}`;
  if (!isCell(m.openingBalance) || !isCell(m.closingBalance)) return "openingBalance and closingBalance are both required ({line, column} integers): one anchor only catches truncation on its own side";
  if (m.accountAnchor !== undefined && !isCell(m.accountAnchor)) return "accountAnchor must be {line, column} integers";
  if (m.currencyAnchor !== undefined && !isCell(m.currencyAnchor)) return "currencyAnchor must be {line, column} integers";
  const skip = m.skipLines ?? 0;
  const footer = m.footerLines ?? 0;
  const outside = (a: { line: number }) => (a.line >= 0 ? a.line < skip : -a.line <= footer);
  for (const [k, a] of [["openingBalance", m.openingBalance], ["closingBalance", m.closingBalance], ["accountAnchor", m.accountAnchor], ["currencyAnchor", m.currencyAnchor]] as const)
    if (a && !outside(a)) return `${k} must lie outside the booking rows: 0 <= line < skipLines, or a negative line within footerLines`;
  return undefined;
}

const fail = (name: string, account: unknown): ParsedStatement => ({
  kind: "account",
  account: typeof account === "string" ? account : "",
  opening: 0,
  closing: 0,
  txns: [],
  checks: [check(name, 1, 0, "count")],
  reconciled: false,
});

/**
 * Parse a CSV export by a mapping. The result is gated like every parser:
 * each row's balance must equal the previous balance plus its amount, and the
 * closing balance must follow from the opening balance and the bookings. An
 * unreadable row fails the statement; nothing is guessed. The opening balance
 * is derived from the first row, so that check alone is circular: the
 * statement's own opening and closing balance (mapping anchors, outside the
 * booking rows) must match it, which catches a file with first or last rows
 * cut off. Any exception while parsing fails the gate instead of escaping.
 */
export function parseCsv(src: string, mapping: CsvMapping): ParsedStatement {
  try {
    return parseCsvUnsafe(src, mapping);
  } catch (e) {
    return fail(`parsed without error: ${e instanceof Error ? e.message : String(e)}`, mapping?.account);
  }
}

function parseCsvUnsafe(src: string, mapping: CsvMapping): ParsedStatement {
  const bad = validateMapping(mapping);
  if (bad) return fail(`valid mapping: ${bad}`, mapping?.account);
  const currency = mapping.currency ?? "CHF";

  const all = parseCsvRows(src, mapping.delimiter ?? ",");
  const anchorCell = (a: { line: number; column: number }): string | undefined =>
    all[a.line < 0 ? all.length + a.line : a.line]?.[a.column];
  const anchor = (a: { line: number; column: number }) => {
    const t = anchorCell(a);
    return t === undefined ? undefined : csvRappen(t, mapping.number);
  };
  const expectedOpening = anchor(mapping.openingBalance);
  const expectedClosing = anchor(mapping.closingBalance);
  const footer = mapping.footerLines ?? 0;
  const rows = all.slice(mapping.skipLines ?? 0, footer ? -footer : undefined);
  const head = mapping.header !== false ? rows.shift()?.map((h) => h.trim()) : undefined;
  const col = (c: string | number | undefined): number | undefined =>
    typeof c === "number" || c === undefined ? c : head?.indexOf(c);
  const c = mapping.columns;
  const idx = {
    date: col(c.date),
    valueDate: col(c.valueDate),
    text: c.text.map(col),
    amount: col(c.amount),
    debit: col(c.debit),
    credit: col(c.credit),
    balance: col(c.balance),
    currency: col(c.currency),
  };
  const required = [idx.date, idx.balance, ...idx.text, ...(mapping.sign === "unsigned" ? [idx.debit, idx.credit] : [idx.amount])];
  if (required.some((i) => i === undefined || i < 0)) return fail("all mapped columns found in the header", mapping.account);
  if ([idx.valueDate, idx.currency].some((i) => i !== undefined && i < 0) || (c.currency !== undefined && idx.currency === undefined)) return fail("all mapped columns found in the header", mapping.account);

  const cell = (r: string[], i: number | undefined) => (i === undefined ? "" : (r[i] ?? "").trim());
  const money = (s: string) => csvRappen(s, mapping.number);
  type Row = { txn: ParsedTxn; balance: number };
  const parsed: Row[] = [];
  let unreadable = 0;
  let otherCurrency = 0;
  for (const r of rows) {
    if (isBlank(r)) continue; // a blank line between bookings is not a booking
    if (idx.currency !== undefined && cell(r, idx.currency).toUpperCase() !== currency) otherCurrency++;
    const date = csvDate(cell(r, idx.date), mapping.dateFormat);
    const vd = cell(r, idx.valueDate);
    const valueDate = vd ? csvDate(vd, mapping.dateFormat) : undefined;
    const balance = money(cell(r, idx.balance));
    let amount: number | undefined;
    if (mapping.sign === "unsigned") {
      const d = cell(r, idx.debit);
      const k = cell(r, idx.credit);
      const dv = d ? money(d) : undefined;
      const kv = k ? money(k) : undefined;
      // Exactly one of the two columns holds the amount; a 0.00 in the other counts as empty.
      if (d && k) {
        if (dv !== undefined && kv !== undefined && dv >= 0 && kv >= 0 && (dv === 0 || kv === 0)) amount = kv - dv;
      } else if (d) {
        if (dv !== undefined && dv >= 0) amount = -dv;
      } else if (kv !== undefined && kv >= 0) amount = kv;
    } else {
      const a = money(cell(r, idx.amount));
      if (a !== undefined) amount = mapping.sign === "inverted" ? -a : a;
    }
    if (!date || (vd && !valueDate) || balance === undefined || amount === undefined) {
      unreadable++;
      continue;
    }
    const text = idx.text.map((i) => cell(r, i)).filter(Boolean).join(" ").replace(/\s+/g, " ");
    parsed.push({ txn: { date, ...(valueDate ? { valueDate } : {}), amount, currency, text, details: [], boxes: [] }, balance });
  }

  const chrono = mapping.order === "newest-first" ? parsed.reverse() : parsed;
  const checks: Check[] = [check("all rows readable", 0, unreadable, "count")];
  let chainBreaks = 0;
  for (let i = 1; i < chrono.length; i++) if (chrono[i - 1]!.balance + chrono[i]!.txn.amount !== chrono[i]!.balance) chainBreaks++;
  checks.push(check("each balance = previous balance + amount", 0, chainBreaks, "count"));

  // With no bookings the statement's own balances must agree with each other.
  const opening = chrono.length ? chrono[0]!.balance - chrono[0]!.txn.amount : (expectedOpening ?? 0);
  const closing = chrono.length ? chrono.at(-1)!.balance : (expectedClosing ?? 0);
  checks.push(check("opening + bookings = closing", closing, opening + chrono.reduce((a, r) => a + r.txn.amount, 0), "money"));
  // The balance column alone cannot detect cut-off rows: the opening is derived
  // from the first row. The statement's own opening and closing must agree.
  checks.push(check("opening balance readable", 1, expectedOpening === undefined ? 0 : 1, "count"));
  checks.push(check("closing balance readable", 1, expectedClosing === undefined ? 0 : 1, "count"));
  if (expectedOpening !== undefined) checks.push(total("opening balance matches the statement's", expectedOpening, opening, "money"));
  if (expectedClosing !== undefined) checks.push(total("closing balance matches the statement's", expectedClosing, closing, "money"));
  if (mapping.accountAnchor) {
    const norm = (t: string | undefined) => normaliseAccount(t ?? "");
    checks.push(check("account matches the file's", 1, norm(anchorCell(mapping.accountAnchor)) === norm(mapping.account) && norm(mapping.account) !== "" ? 1 : 0, "count"));
  }
  if (statesCurrency(mapping)) {
    // The cell may say more than the code ("Currency: EUR"); no other supported code may stand beside it.
    const codes = mapping.currencyAnchor && (anchorCell(mapping.currencyAnchor) ?? "").toUpperCase().match(/\b[A-Z]{3}\b/g)?.filter(isCurrency);
    const inCell = !mapping.currencyAnchor || (!!codes?.length && codes.every((x) => x === currency));
    // Without a row the column states nothing.
    const inRows = c.currency === undefined || (chrono.length > 0 && otherCurrency === 0);
    checks.push(check("the file states the mapping's currency", 1, inCell && inRows ? 1 : 0, "count"));
  }
  const dates = chrono.map((r) => r.txn.date).sort();
  return {
    kind: "account",
    account: normaliseAccount(mapping.account),
    // Absent means CHF, so franc statements read as before.
    ...(currency === "CHF" ? {} : { currency }),
    periodStart: dates[0],
    periodEnd: dates.at(-1),
    opening,
    closing,
    txns: chrono.map((r) => r.txn),
    checks,
    reconciled: checks.every((k) => k.ok),
  };
}

export const parser: Parser<ParsedStatement> = {
  id: "csv",
  kind: "csv",
  input: "text",
  institution: "Any bank (user mapping)",
  country: "CH",
  docType: "statement",
  detect: ({ name, data }) => (data !== undefined && /\.csv$/i.test(name) ? { confidence: 0.6, reason: "file name" } : null),
  // Without a mapping the result fails its "valid mapping" check.
  parse: ({ data, mapping }) => parseCsv(typeof data === "string" ? data : decodeCsv(data ?? new Uint8Array()), mapping!),
};
