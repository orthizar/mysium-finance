import { check, type Check, type ParsedStatement, type ParsedTxn } from "./common";

/**
 * A bank's CSV export described as data. Plain JSON, so it can live in a file
 * next to the export and be reviewed without reading code.
 */
export interface CsvMapping {
  /** Mapping name, for example the bank and export type. */
  name: string;
  /** Account label stored on the statement. */
  account: string;
  delimiter?: string; // default ","
  /** Lines to skip before the header row. */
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
   * read from a cell outside the booking rows. `line` counts raw lines from
   * the top (0-based) or, when negative, from the bottom (-1 is the last
   * line). Lines read from the bottom are not bookings: set `footerLines`.
   * Both are required: with one anchor, a file cut at the other end would still reconcile.
   */
  openingBalance: { line: number; column: number };
  closingBalance: { line: number; column: number };
  /** Trailing lines that are not bookings (totals, closing balance). */
  footerLines?: number; // default 0
  /** Row order of the export; reconciliation walks it chronologically. */
  order: "oldest-first" | "newest-first";
}

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsvRows(src: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = src.replace(/^﻿/, "");
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((f) => f.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      endRow();
    } else field += c;
  }
  endRow();
  return rows;
}

/** An amount with exactly two decimals in the mapping's number format, as Rappen. */
export function csvRappen(s: string, fmt: CsvMapping["number"]): number | undefined {
  let t = s.trim().replace(/[\s’]/g, "");
  if (fmt.thousands && fmt.thousands.trim()) t = t.split(fmt.thousands.trim()).join("");
  if (fmt.decimal !== ".") t = t.split(fmt.decimal).join(".");
  const m = /^([+-]?)(\d+)\.(\d{2})$/.exec(t);
  if (!m) return undefined;
  const v = Number(m[2]) * 100 + Number(m[3]);
  return m[1] === "-" ? -v : v;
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

export function validateMapping(m: CsvMapping): string | undefined {
  const c = m.columns;
  if (!c || c.date === undefined || c.balance === undefined) return "date and balance columns are required";
  if (!c.text?.length) return "at least one text column is required";
  if (m.sign === "unsigned") {
    if (c.debit === undefined || c.credit === undefined) return "unsigned needs debit and credit columns";
  } else if (m.sign === "signed" || m.sign === "inverted") {
    if (c.amount === undefined) return "signed and inverted need an amount column";
  } else return "sign must be signed, inverted or unsigned";
  if (!/YY/.test(m.dateFormat) || !m.dateFormat.includes("MM") || !m.dateFormat.includes("DD")) return "dateFormat needs DD, MM and YYYY or YY";
  if (m.order !== "oldest-first" && m.order !== "newest-first") return "order must be oldest-first or newest-first";
  if (!m.openingBalance || !m.closingBalance) return "openingBalance and closingBalance are both required: one anchor only catches truncation on its own side";
  if (m.closingBalance && m.closingBalance.line >= 0 && !m.footerLines) return "a closingBalance read from the top must be outside the rows; use a negative line and footerLines";
  if (!m.number || !m.number.decimal) return "number.decimal is required";
  return undefined;
}

const fail = (name: string, account: string): ParsedStatement => ({
  kind: "account",
  account,
  opening: 0,
  closing: 0,
  txns: [],
  checks: [check(name, 1, 0)],
  reconciled: false,
});

/**
 * Parse a CSV export by a mapping. The result is gated like every parser:
 * each row's balance must equal the previous balance plus its amount, and the
 * closing balance must follow from the opening balance and the bookings. An
 * unreadable row fails the statement; nothing is guessed. The opening balance
 * is derived from the first row, so that check alone is circular: the
 * statement's own opening and/or closing balance (mapping anchors) must match
 * it, which catches a file with first or last rows cut off.
 */
export function parseCsv(src: string, mapping: CsvMapping): ParsedStatement {
  const bad = validateMapping(mapping);
  if (bad) return fail(`valid mapping: ${bad}`, mapping.account);

  const all = parseCsvRows(src, mapping.delimiter ?? ",");
  const anchorCell = (a: { line: number; column: number } | undefined): string | undefined =>
    a ? all[a.line < 0 ? all.length + a.line : a.line]?.[a.column] : undefined;
  const anchor = (a: { line: number; column: number } | undefined) => {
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
  };
  const required = [idx.date, idx.balance, ...idx.text, ...(mapping.sign === "unsigned" ? [idx.debit, idx.credit] : [idx.amount])];
  if (required.some((i) => i === undefined || i < 0)) return fail("all mapped columns found in the header", mapping.account);
  if (idx.valueDate !== undefined && idx.valueDate < 0) return fail("all mapped columns found in the header", mapping.account);

  const cell = (r: string[], i: number | undefined) => (i === undefined ? "" : (r[i] ?? "").trim());
  const money = (s: string) => csvRappen(s, mapping.number);
  type Row = { txn: ParsedTxn; balance: number };
  const parsed: Row[] = [];
  let unreadable = 0;
  for (const r of rows) {
    const date = csvDate(cell(r, idx.date), mapping.dateFormat);
    const vd = cell(r, idx.valueDate);
    const valueDate = vd ? csvDate(vd, mapping.dateFormat) : undefined;
    const balance = money(cell(r, idx.balance));
    let amount: number | undefined;
    if (mapping.sign === "unsigned") {
      const d = cell(r, idx.debit);
      const k = cell(r, idx.credit);
      // Exactly one of the two columns holds the amount.
      if (!!d !== !!k) {
        const v = money(d || k);
        if (v !== undefined && v >= 0) amount = d ? -v : v;
      }
    } else {
      const a = money(cell(r, idx.amount));
      if (a !== undefined) amount = mapping.sign === "inverted" ? -a : a;
    }
    if (!date || (vd && !valueDate) || balance === undefined || amount === undefined) {
      unreadable++;
      continue;
    }
    const text = idx.text.map((i) => cell(r, i)).filter(Boolean).join(" ").replace(/\s+/g, " ");
    parsed.push({ txn: { date, ...(valueDate ? { valueDate } : {}), amount, currency: "CHF", text, details: [], boxes: [] }, balance });
  }

  const chrono = mapping.order === "newest-first" ? parsed.reverse() : parsed;
  const checks: Check[] = [check("all rows readable", 0, unreadable), check("has bookings", 1, chrono.length ? 1 : 0)];
  let chainBreaks = 0;
  for (let i = 1; i < chrono.length; i++) if (chrono[i - 1]!.balance + chrono[i]!.txn.amount !== chrono[i]!.balance) chainBreaks++;
  checks.push(check("each balance = previous balance + amount", 0, chainBreaks));

  const opening = chrono.length ? chrono[0]!.balance - chrono[0]!.txn.amount : 0;
  const closing = chrono.at(-1)?.balance ?? 0;
  checks.push(check("opening + bookings = closing", closing, opening + chrono.reduce((a, r) => a + r.txn.amount, 0)));
  // The balance column alone cannot detect cut-off rows: the opening is derived
  // from the first row. The statement's own opening/closing must agree.
  if (mapping.openingBalance) checks.push(check("opening balance matches the statement's", expectedOpening ?? Number.NaN, opening));
  if (mapping.closingBalance) checks.push(check("closing balance matches the statement's", expectedClosing ?? Number.NaN, closing));
  const dates = chrono.map((r) => r.txn.date).sort();
  return {
    kind: "account",
    account: mapping.account,
    periodStart: dates[0],
    periodEnd: dates.at(-1),
    opening,
    closing,
    txns: chrono.map((r) => r.txn),
    checks,
    reconciled: checks.every((k) => k.ok),
  };
}
