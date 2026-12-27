/** The CSV mapping form's data: the stored shape (see core's CsvMapping), the form state and the conversions between them. */

export type Column = string | number;
export interface Cell {
  line: number;
  column: number;
}

export interface Mapping {
  name: string;
  account: string;
  /** Absent means CHF. */
  currency?: string;
  accountAnchor?: Cell;
  currencyAnchor?: Cell;
  delimiter?: string;
  skipLines?: number;
  footerLines?: number;
  header?: boolean;
  columns: { date: Column; valueDate?: Column; text: Column[]; amount?: Column; debit?: Column; credit?: Column; balance: Column; currency?: Column };
  dateFormat: string;
  number: { thousands?: string; decimal: string };
  sign: "signed" | "inverted" | "unsigned";
  openingBalance: Cell;
  closingBalance: Cell;
  order: "oldest-first" | "newest-first";
}

export interface PreviewRow {
  line: number;
  cells: string[];
}

export interface TestResult {
  problem?: string;
  reconciled: boolean;
  checks: { name: string; ok: boolean; expected: number; actual: number; unit: "money" | "count" }[];
  opening?: number;
  closing?: number;
  count: number;
  txns: { date: string; amount: number; text: string }[];
}

export interface Preview {
  total: number;
  rows: PreviewRow[];
  error?: string;
  result?: TestResult;
}

export interface Form {
  name: string;
  account: string;
  currency: string;
  delimiter: string;
  skipLines: string;
  footerLines: string;
  header: boolean;
  date: Column | null;
  valueDate: Column | null;
  text: Column[];
  amount: Column | null;
  debit: Column | null;
  credit: Column | null;
  balance: Column | null;
  dateFormat: string;
  decimal: string;
  thousands: string;
  sign: Mapping["sign"];
  order: Mapping["order"];
  openingBalance: Cell | null;
  closingBalance: Cell | null;
  accountAnchor: Cell | null;
  currencyAnchor: Cell | null;
  currencyColumn: Column | null;
}

export const emptyForm: Form = {
  name: "",
  account: "",
  currency: "CHF",
  delimiter: ";",
  skipLines: "0",
  footerLines: "0",
  header: true,
  date: null,
  valueDate: null,
  text: [],
  amount: null,
  debit: null,
  credit: null,
  balance: null,
  dateFormat: "DD.MM.YYYY",
  decimal: ".",
  thousands: "'",
  sign: "signed",
  order: "oldest-first",
  openingBalance: null,
  closingBalance: null,
  accountAnchor: null,
  currencyAnchor: null,
  currencyColumn: null,
};

export const toForm = (m: Mapping): Form => ({
  name: m.name,
  account: m.account,
  currency: m.currency ?? "CHF",
  delimiter: m.delimiter ?? ",",
  skipLines: String(m.skipLines ?? 0),
  footerLines: String(m.footerLines ?? 0),
  header: m.header !== false,
  date: m.columns.date,
  valueDate: m.columns.valueDate ?? null,
  text: m.columns.text,
  amount: m.columns.amount ?? null,
  debit: m.columns.debit ?? null,
  credit: m.columns.credit ?? null,
  balance: m.columns.balance,
  dateFormat: m.dateFormat,
  decimal: m.number.decimal,
  thousands: m.number.thousands ?? "",
  sign: m.sign,
  order: m.order,
  openingBalance: m.openingBalance,
  closingBalance: m.closingBalance,
  accountAnchor: m.accountAnchor ?? null,
  currencyAnchor: m.currencyAnchor ?? null,
  currencyColumn: m.columns.currency ?? null,
});

export const count = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : 0);

export type FieldErrors = Partial<Record<keyof Form, string>>;

/** What is still missing, per field. An export without a balance column cannot pass. */
export function formErrors(f: Form): FieldErrors {
  const e: FieldErrors = {};
  if (!f.name.trim()) e.name = "Enter a name for this mapping.";
  if (!f.account.trim()) e.account = "Enter the account, as the file shows it.";
  if (f.date === null) e.date = "Choose the booking date column.";
  if (!f.text.length) e.text = "Choose at least one text column.";
  if (f.sign === "unsigned") {
    if (f.debit === null) e.debit = "Choose the debit column.";
    if (f.credit === null) e.credit = "Choose the credit column.";
  } else if (f.amount === null) e.amount = "Choose the amount column.";
  if (f.balance === null) e.balance = "Choose the balance column. Exports without one cannot be imported.";
  if (!f.openingBalance) e.openingBalance = "Choose the cell with the opening balance.";
  if (!f.closingBalance) e.closingBalance = "Choose the cell with the closing balance.";
  if (!f.accountAnchor) e.accountAnchor = "Choose the cell that names the account.";
  return e;
}

export function toMapping(f: Form): Mapping {
  const unsigned = f.sign === "unsigned";
  return {
    name: f.name.trim(),
    account: f.account,
    currency: f.currency === "CHF" ? undefined : f.currency,
    accountAnchor: f.accountAnchor ?? undefined,
    currencyAnchor: f.currencyAnchor ?? undefined,
    delimiter: f.delimiter,
    skipLines: count(f.skipLines),
    footerLines: count(f.footerLines),
    header: f.header,
    columns: {
      date: f.date!,
      valueDate: f.valueDate ?? undefined,
      text: f.text,
      amount: unsigned ? undefined : (f.amount ?? undefined),
      debit: unsigned ? (f.debit ?? undefined) : undefined,
      credit: unsigned ? (f.credit ?? undefined) : undefined,
      balance: f.balance!,
      currency: f.currencyColumn ?? undefined,
    },
    dateFormat: f.dateFormat,
    number: { decimal: f.decimal, thousands: f.thousands || undefined },
    sign: f.sign,
    openingBalance: f.openingBalance!,
    closingBalance: f.closingBalance!,
    order: f.order,
  };
}

/** The columns to offer: by header name, or by position without a header row. Empty without a sample. */
export function columnChoices(preview: Preview | undefined, skipLines: number, header: boolean): { value: Column; label: string }[] {
  const row = preview?.rows.find((r) => r.line === skipLines);
  if (!row) return [];
  if (!header) return row.cells.map((c, i) => ({ value: i, label: `Column ${i + 1}: ${c || "empty"}` }));
  const seen = new Set<string>();
  return row.cells
    .map((c) => c.trim())
    .filter((c) => c && !seen.has(c) && seen.add(c))
    .map((c) => ({ value: c, label: c }));
}

/** The cells outside the booking rows: the skipped lines at the top, and the footer lines counted from the end. */
export function anchorChoices(preview: Preview | undefined, skipLines: number, footerLines: number): { value: Cell; label: string }[] {
  if (!preview) return [];
  const out: { value: Cell; label: string }[] = [];
  for (const r of preview.rows) {
    const fromEnd = r.line - preview.total; // -1 is the last line
    const line = r.line < skipLines ? r.line : -fromEnd <= footerLines ? fromEnd : null;
    if (line === null) continue;
    r.cells.forEach((c, column) => {
      if (c.trim()) out.push({ value: { line, column }, label: `Line ${r.line + 1}, column ${column + 1}: ${c}` });
    });
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
