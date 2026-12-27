/**
 * Which printed figures follow from which, per parser. Every figure starts as a new random value
 * (index.ts); a rule here then overwrites the ones the document derives from others, in the order
 * its checks read them. A rule that misreads a layout is safe: the output does not reconcile and
 * nothing is written.
 */
import { closeEnough, sum } from "../parsers/common";
import { compactLine, isTableHeader, ROWS } from "../parsers/bank-statement";
import { isStatementHeader } from "../parsers/postfinance/rep";
import { COST_SHARE } from "../parsers/swica/leistungsabrechnung";
import { columnEdges, isColumnHeading } from "../parsers/visana/leistungsabrechnung";

/** A printed number: `value` is scaled by 10^dp (Rappen when dp is 2). */
export interface Cell {
  x1: number;
  dp: number;
  value: number;
  /** Printed without decimals; `dp` is then 2. A rule that sets another precision clears it. */
  whole?: boolean;
}

export interface Line {
  page: number;
  /** The line as printed in the original. */
  text: string;
  words: { text: string; x0: number; x1: number }[];
  cells: Cell[];
}

type Rule = (lines: Line[]) => void;

const num = (c: Cell) => c.value / 10 ** c.dp;
const set = (c: Cell | undefined, value: number) => {
  if (c) c.value = value;
};
const round5 = (r: number) => Math.round(r / 5) * 5;
const amounts = (l: Line | undefined) => l?.cells.filter((c) => c.dp === 2) ?? [];
const last = (l: Line | undefined) => amounts(l).at(-1);
const value = (l: Line | undefined) => last(l)?.value ?? 0;

const rep: Rule = (lines) => {
  let cols: { name: "credit" | "debit" | "valuta" | "saldo"; x1: number }[] = [];
  let balance: number | undefined;
  let credit = 0;
  let debit = 0;
  for (const l of lines) {
    if (isStatementHeader(l.text)) {
      const headers = [["credit", "Gutschrift", 0], ["debit", "Lastschrift", 0], ["valuta", "Valuta", 30], ["saldo", "Saldo", 0]] as const;
      cols = headers.flatMap(([name, label, dx]) => {
        const w = l.words.find((w) => w.text.startsWith(label));
        return w ? [{ name, x1: w.x1 + dx }] : [];
      });
      continue;
    }
    if (!cols.length) continue;
    const cell: Partial<Record<string, Cell>> = {};
    for (const c of amounts(l)) cell[cols.reduce((a, b) => (Math.abs(b.x1 - c.x1) < Math.abs(a.x1 - c.x1) ? b : a)).name] = c;
    if (/\bKontostand\b/.test(l.text)) {
      if (balance === undefined) balance = cell.saldo?.value;
      else set(cell.saldo, balance);
    } else if (/\bTotal\b/.test(l.text)) {
      set(cell.credit, credit);
      set(cell.debit, debit);
    } else if (/\bÜbertrag\b/.test(l.text)) {
      set(cell.saldo, balance ?? 0);
    } else {
      credit += cell.credit?.value ?? 0;
      debit += cell.debit?.value ?? 0;
      if (balance === undefined) continue;
      balance += (cell.credit?.value ?? 0) - (cell.debit?.value ?? 0);
      set(cell.saldo, balance);
    }
  }
};

const kk: Rule = (lines) => {
  let section: "payments" | "txns" | undefined;
  let payments = 0;
  let charges = 0;
  let running = 0;
  let summary: Line | undefined;
  let sawHeader = false;
  for (const l of lines) {
    if (/^Ihre Zahlungen/.test(l.text)) section = "payments";
    else if (/^Transaktionen\b/.test(l.text)) section = "txns";
    if (/Saldo letzte (Rechnung|Übersicht)/.test(l.text)) sawHeader = true;
    else if (sawHeader && !summary && amounts(l).length >= 3) summary = l;
    else if (/^Total Zahlungen/.test(l.text)) set(last(l), payments);
    else if (/^Total\b/.test(l.text)) {
      set(last(l), running);
      running = 0;
    } else if (section && /^\d{2}\.\d{2}\.\d{2} /.test(l.text)) {
      if (section === "payments") payments += value(l);
      else {
        charges += value(l);
        running += value(l);
      }
    }
  }
  const [before, pay, tx, next] = amounts(summary);
  set(pay, payments);
  set(tx, charges);
  set(next, round5((before?.value ?? 0) + payments + charges));
};

const tax: Rule = (lines) => {
  const line = (re: RegExp) => lines.find((l) => re.test(l.text));
  const before = last(line(/Kontostand(?! nach)/));
  // Gross interest has a credit and, rarely, a debit column: the credit is the larger.
  const [credit, debit] = amounts(line(/^Bruttozins/));
  if (credit && debit && debit.value > credit.value) [credit.value, debit.value] = [debit.value, credit.value];
  const interest = (credit?.value ?? 0) - (debit?.value ?? 0);
  set(last(line(/^Zins\b/)), interest);
  const vst = last(line(/^Verrechnungssteuer/));
  set(vst, Math.round(interest * 0.35));
  const net = interest - (vst?.value ?? 0);
  set(last(line(/^Nettozins/)), net);
  set(last(line(/Kontostand nach Zinsabschluss/)), (before?.value ?? 0) + net);
};

const cre: Rule = (lines) => {
  const start = lines.findIndex((l) => /^Empfänger/.test(l.text));
  const end = lines.findIndex((l, i) => i > start && /^Total\b/.test(l.text));
  if (end < 0) return;
  set(last(lines[end]), sum(lines.slice(start + 1, end).filter((l) => /^[A-Z]{3}\b/.test(l.text)).map(value)));
};

/** Units x price, in Rappen. */
const worth = (units: Cell, price: Cell) => Math.round(num(units) * num(price) * 100);

const dep: Rule = (lines) => {
  const find = (re: RegExp) => lines.find((l) => re.test(l.text));
  const title = find(/^(Transaktionsabrechnung|Ausschüttung|Gebührenbelastung|Depotauszug|E-Steuerauszug)/)?.text ?? "";
  if (title.startsWith("Transaktionsabrechnung")) {
    const row = lines[lines.findIndex((l) => /^Position\b.*Anteile/.test(l.text)) + 1];
    const units = row?.cells[0];
    const price = row?.cells.at(-1);
    if (!units || !price || units === price) return;
    const gross = worth(units, price);
    set(last(find(/^Kurswert/)), gross);
    set(last(find(/^Total\b/)), gross + value(find(/^Kommission/)));
  } else if (title.startsWith("Ausschüttung")) {
    const i = lines.findIndex((l) => /^ISIN\b/.test(l.text));
    const units = lines[i - 1]?.cells.at(-1);
    const rate = find(/^Ausschüttung\s+[A-Z]{3}\s/)?.cells[0];
    if (!units || !rate) return;
    const gross = worth(units, rate);
    const vst = last(find(/^Verrechnungssteuer/));
    set(last(find(/^Betrag\b/)), gross);
    set(vst, Math.round(gross * 0.35));
    set(last(find(/^Total\b/)), gross - (vst?.value ?? 0));
  } else if (title.startsWith("Gebührenbelastung")) {
    const start = lines.findIndex((l) => l.text === "Depotgebühren");
    const end = lines.findIndex((l) => /^Depotgebühren inkl\. MWST/.test(l.text));
    if (end < 0) return;
    const incl = sum(lines.slice(start + 1, end).map(value));
    set(last(lines[end]), incl);
    set(last(find(/^Total\b/)), incl);
  } else if (title.startsWith("Depotauszug")) {
    let total = 0;
    for (const l of lines) {
      if (!/^[A-Z]{2}[A-Z0-9]{9}\d\b/.test(l.text)) continue;
      // Anzahl, Einstandspreis, Marktkurs, Marktwert, Marktwert CHF, …
      const [units, , price, marketValue, chf] = l.cells;
      if (!units || !price || !marketValue || !chf) return;
      const v = worth(units, price);
      if (!closeEnough(num(units), num(price), v)) return;
      set(marketValue, v);
      set(chf, v);
      total += v;
    }
    set(amounts(find(/^Total\b/))[0], total);
    set(amounts(find(/^Endwert\b/))[0], total);
  }
};

const lohnausweis: Rule = (lines) => {
  for (const page of new Set(lines.map((l) => l.page))) {
    const z = new Map<string, Cell>();
    for (const l of lines) {
      if (l.page !== page) continue;
      const key = /^(10\.[12]|2\.[123]|\d{1,2})[.\s]/.exec(`${l.text} `)?.[1];
      const c = l.cells.at(-1);
      if (key && c) z.set(key, c);
    }
    const v = (k: string) => Math.abs(z.get(k)?.value ?? 0);
    const has = (ks: string[]) => ks.some((k) => z.has(k));
    const benefitLines = ["2.1", "2.2", "2.3"];
    const pensionLines = ["10.1", "10.2"];
    const benefits = has(benefitLines) ? sum(benefitLines.map(v)) : v("2");
    if (has(benefitLines)) set(z.get("2"), benefits);
    const gross = v("1") + benefits + v("3") + v("4") + v("5") + v("6") + v("7");
    set(z.get("8"), gross);
    // Deductions stay well below the gross (about a tenth each), in whole francs, keeping their sign.
    for (const k of ["9", "10.1", "10.2"]) {
      const c = z.get(k);
      if (c?.value) c.value = Math.sign(c.value) * Math.floor(gross / 1000 - (v(k) % 9000) / 100) * 100;
    }
    const pension = has(pensionLines) ? v("10.1") + v("10.2") : v("10");
    const head = z.get("10");
    if (head && has(pensionLines)) head.value = head.value < 0 ? -pension : pension;
    set(z.get("11"), gross - v("9") - pension);
  }
};

/** The form's total is the sum of the contribution lines above it, page by page. */
const pillar3a: Rule = (lines) => {
  for (const page of new Set(lines.map((l) => l.page))) {
    const own = lines.filter((l) => l.page === page);
    const end = own.findIndex((l) => /(TotalBeiträge|Totaldescotisations).*3a/i.test(l.text.replace(/\s/g, "")));
    const total = last(own[end]);
    if (!total) continue;
    // As the parser reads them: the rows below the last column heading, in the total's column.
    let head = -1;
    for (let i = 0; i < end; i++) if (/Année|Anno/.test(own[i]!.text.replace(/\s/g, ""))) head = i;
    total.value = sum(own.slice(head + 1, end).map((l) => amounts(l).find((c) => Math.abs(c.x1 - total.x1) <= 10)?.value ?? 0));
  }
};

const kontoauszug: Rule = (lines) => {
  let cols: { debit: number; credit: number; saldo: number } | undefined;
  let balance = 0;
  let debit = 0;
  let credit = 0;
  let opening: Cell | undefined;
  const summary: [string, Cell][] = [];
  const rows: { line: Line; row: string; cell: (name: "debit" | "credit" | "saldo") => Cell | undefined }[] = [];
  for (const line of lines) {
    const compact = compactLine(line.text);
    if (isTableHeader(compact)) {
      const at = (re: RegExp) => line.words.find((w) => re.test(compactLine(w.text)));
      const d = at(/Be[lt]astung/);
      const c = at(/Gutschrift/);
      const s = at(/^CHF$/) ?? at(/Sa[lt]do/);
      if (d && c && s) cols = { debit: d.x1, credit: c.x1, saldo: s.x1 };
      continue;
    }
    if (!cols) {
      const m = /^(Anfangssa[lt]do|Be[lt]astungen|Gutschriften|Sch[lt]usssa[lt]do)/.exec(compact);
      const cell = amounts(line)[0];
      if (m && cell) summary.push([m[1]!, cell]);
      continue;
    }
    const x = cols;
    const cell = (name: keyof typeof x) => amounts(line).find((c) => Math.abs(c.x1 - x[name]) < 30);
    rows.push({ line, row: compact.replace(/^[^A-Za-z]+/, ""), cell });
  }
  const dated = (l: Line) => /^\d{2}\.\d{2}\.\d{2}/.test(compactLine(l.text));
  const booking = (r: (typeof rows)[number]) => dated(r.line) && !!(r.cell("debit") ?? r.cell("credit"));
  // The opening is raised by all the debits, so that no balance turns negative.
  const spent = sum(rows.filter(booking).map((r) => r.cell("debit")?.value ?? 0));
  for (const r of rows) {
    const saldo = r.cell("saldo");
    if (ROWS.opening.test(r.row) && !opening && saldo) {
      saldo.value += spent;
      opening = saldo;
      balance = saldo.value;
    } else if (booking(r)) {
      const out = r.cell("debit")?.value ?? 0;
      const into = r.cell("credit")?.value ?? 0;
      debit += out;
      credit += into;
      balance += into - out;
      set(saldo, balance);
    } else if (ROWS.turnover.test(r.row) || ROWS.per.test(compactLine(r.line.text))) {
      set(r.cell("debit"), debit);
      set(r.cell("credit"), credit);
      set(saldo, balance);
    } else if (ROWS.closing.test(r.row)) set(saldo, balance);
  }
  for (const [name, cell] of summary) {
    set(cell, name.startsWith("Anf") ? (opening?.value ?? 0) : name.startsWith("Be") ? debit : name.startsWith("Gut") ? credit : balance);
  }
};

/** Balances run through the rows; a section's totals and closing balance follow from them. */
const yuh: Rule = (lines) => {
  let cols: { debit: number; credit: number; saldo: number; debitLeft: number; creditLeft: number } | undefined;
  let balance = 0;
  let debit = 0;
  let credit = 0;
  /** An overview prints a section's figures above its table: opening, debits, credits, closing. */
  let summary: Cell[] = [];
  const settle = () => {
    set(summary[1], debit);
    set(summary[2], credit);
    set(summary[3], balance);
  };
  /** Closing balance per currency section, for page 1's list of them. */
  const closings = new Map<string, number>();
  let currency = "";
  for (const l of lines) {
    const section = /^(?:KONTOAUSZUG|Kontoauszug) in ([A-Z]{3})$/.exec(l.text);
    if (section) {
      settle();
      currency = section[1]!;
      summary = [];
      cols = undefined;
      debit = credit = 0;
      continue;
    }
    const at = (label: RegExp) => l.words.find((w) => label.test(w.text));
    const [d, c, s] = [at(/^Belastung$/i), at(/^Gutschrift$/i), at(/^Saldo( in [A-Z]{3}| \([A-Z]{3}\))?$/i)];
    if (d && c && s) {
      cols = { debit: d.x1, credit: c.x1, saldo: s.x1, debitLeft: d.x0, creditLeft: c.x0 };
      continue;
    }
    const figures = amounts(l);
    if (!cols) {
      if (/^(Saldo per|Total [Bb]elastung|Total [Gg]utschrift)\b/.test(l.text) && figures[0]) {
        summary.push(figures[0]);
        if (summary.length === 1) balance = figures[0].value;
      }
      continue;
    }
    const cell: Partial<Record<"debit" | "credit" | "saldo", Cell>> = {};
    for (const f of figures) {
      // A credit and its value date can be one word; its right edge is then the date's.
      const joined = l.words.some((w) => w.x1 === f.x1 && /\s\d{2}\.\d{2}\.\d{4}$/.test(w.text));
      const x0 = l.words.find((w) => w.x1 === f.x1)?.x0 ?? -100;
      const col = joined
        ? "credit"
        : ((["debit", "credit", "saldo"] as const).find((k) => Math.abs(f.x1 - cols![k]) <= 20) ??
          (["debit", "credit"] as const).find((k) => Math.abs(x0 - cols![`${k}Left`]) <= 6));
      if (col) cell[col] = f;
    }
    if (/^Total [A-Z]{3}\b/.test(l.text)) {
      set(figures.at(-1), balance);
      closings.set(currency, balance);
    } else if (/\bNeuer Saldo\b/.test(l.text)) {
      set(cell.debit, debit);
      set(cell.credit, credit);
      set(cell.saldo, balance);
    } else if (/\b(Saldo Übertrag|Anfangsbestand)\b/.test(l.text)) set(cell.saldo, balance);
    else if (/\bSchlussbilanz\b/.test(l.text)) {
      set(cell.saldo, balance);
      closings.set(currency, balance);
    }
    else if (/\bSaldo per\b/.test(l.text)) {
      balance = cell.saldo?.value ?? 0;
      debit = credit = 0;
    } else if (cell.debit || cell.credit) {
      debit += cell.debit?.value ?? 0;
      credit += cell.credit?.value ?? 0;
      balance += (cell.credit?.value ?? 0) - (cell.debit?.value ?? 0);
      set(cell.saldo, balance);
    }
  }
  settle();
  for (const l of lines) {
    if (l.page !== 1 || !/^(-?\S+\.\d{2} [A-Z]{3}( |$))+$/.test(l.text)) continue;
    const codes = l.text.match(/[A-Z]{3}/g)!;
    amounts(l).forEach((cell, i) => set(cell, closings.get(codes[i]!) ?? cell.value));
  }
};

/** Cost share and insurer are free; every other figure of a claim, and the summary, follows from them. */
const visana: Rule = (lines) => {
  let edges: number[] | undefined;
  let invoice: Line | undefined;
  let items = false;
  let totals = [0, 0, 0, 0, 0, 0];
  let paid: { ihr: number; unsere: number }[] = [];
  let summary = false;
  let listed = 0;
  let sumIhr = 0;
  let sumUnsere = 0;
  let net = 0;
  const column = (c: Cell) => edges!.reduce((best, x, i) => (Math.abs(x - c.x1) < Math.abs(edges![best]! - c.x1) ? i : best), 0);
  for (const l of lines) {
    if (isColumnHeading(l.text)) {
      edges = columnEdges(l.words);
    } else if (/^Zu Ihren Gunsten Zu unseren Gunsten$/.test(l.text)) {
      summary = true;
    } else if (summary) {
      const [a, b] = amounts(l);
      if (/^Den Betrag von CHF/.test(l.text)) set(a, net);
      else if (/^Zu (Ihren|unseren) Gunsten/.test(l.text)) set(a, (net = Math.abs(sumIhr - sumUnsere)));
      else if (/^Total CHF/.test(l.text)) {
        set(a, sumIhr);
        set(b, sumUnsere);
      } else if (a && b) {
        const claim = paid[listed++];
        set(a, claim?.ihr ?? 0);
        set(b, claim?.unsere ?? 0);
        sumIhr += claim?.ihr ?? 0;
        sumUnsere += claim?.unsere ?? 0;
      }
    } else if (/^Total Rechnung/.test(l.text)) {
      items = true;
      totals = [0, 0, 0, 0, 0, 0];
      invoice = l;
    } else if (edges && items && /^Total CHF/.test(l.text)) {
      set(last(invoice), totals[0]!);
      for (const c of amounts(l)) c.value = totals[column(c)]!;
    } else if (/^Zu (Ihren|unseren) Gunsten/.test(l.text)) {
      const ihr = l.text.startsWith("Zu Ihren");
      const amount = ihr ? totals[4]! : totals[5]!;
      set(last(l), amount);
      paid.push({ ihr: ihr ? amount : 0, unsere: ihr ? 0 : amount });
    } else if (edges && items) {
      const cells = amounts(l);
      if (!cells.length) continue;
      const row = [0, 0, 0, 0, 0, 0];
      for (const c of cells) row[column(c)] = c.value;
      row[5] = row[1]! + row[2]! + row[3]!;
      row[0] = row[5] + row[4]!;
      for (const c of cells) c.value = row[column(c)]!;
      totals = totals.map((t, i) => t + row[i]!);
    }
  }
  // The year's cost share: what is used stays within its maximum.
  for (const l of lines) {
    if (!/^(Franchise|Selbstbehalt) /.test(l.text)) continue;
    const [max, used] = amounts(l);
    if (max && used && used.value > max.value) [max.value, used.value] = [used.value, max.value];
  }
};

/** Each invoice follows from its breakdown lines; the totals follow from the invoices. */
const swica: Rule = (lines) => {
  const claims: { line: Line; yours: number; insurer: number }[] = [];
  let open = false;
  let person = 0;
  const four = (l: Line, rows: { yours: number; insurer: number }[]) => {
    const yours = sum(rows.map((r) => r.yours));
    const insurer = sum(rows.map((r) => r.insurer));
    amounts(l).forEach((c, i) => (c.value = [yours + insurer, yours, insurer, insurer][i]!));
  };
  const totalLines: { line: Line; from: number; to: number }[] = [];
  let balance: Line | undefined;
  for (const l of lines) {
    const n = amounts(l).length;
    if (/^Total zu (Ihren|unseren) Gunsten/.test(l.text) && n === 4) totalLines.push({ line: l, from: 0, to: claims.length });
    else if (/^Saldo zu/.test(l.text)) balance = l;
    else if (/^Total\b/.test(l.text) && n === 4) {
      totalLines.push({ line: l, from: person, to: claims.length });
      person = claims.length;
      open = false;
    } else if (n === 4) {
      claims.push({ line: l, yours: 0, insurer: 0 });
      open = true;
    } else if (open && n === 1 && /\bCHF\b/.test(l.text)) claims.at(-1)![COST_SHARE.test(l.text) ? "yours" : "insurer"] += value(l);
  }
  for (const c of claims) four(c.line, [c]);
  for (const t of totalLines) four(t.line, claims.slice(t.from, t.to));
  set(last(balance), sum(claims.map((c) => c.insurer)));
};

/** A derived figure, printed with `dp` decimals. */
const put = (c: Cell | undefined, value: number, dp = 2) => {
  if (c) Object.assign(c, { value, dp, whole: false });
};
/** The cell whose right edge is that of the column at `x1`. */
const column = (l: Line, x1: number) => l.cells.find((c) => Math.abs(c.x1 - x1) <= 4);
/** The cell of the word that starts in `from`…`to`. */
const startingIn = (l: Line | undefined, from: number, to = Infinity) =>
  l?.cells.find((c) => l.words.some((w) => w.x1 === c.x1 && w.x0 >= from && w.x0 < to));
const float = (c: Cell | undefined) => (c ? num(c) : 0);

/** Each entry: gross − tax − costs = net; a foreign one converts to CHF on the next line. */
const sqDividends: Rule = (lines) => {
  let tax = 0;
  let net = 0;
  /** Tax and costs stay small beside the gross, so that no net turns negative. */
  const settle = (l: Line) => {
    const [gross, withheld, costs, paid] = [617, 678, 732, 798].map((x) => column(l, x));
    if (withheld?.value) withheld.value = Math.round((gross?.value ?? 0) * 0.35);
    if (costs?.value) costs.value = Math.round((gross?.value ?? 0) / 100);
    set(paid, (gross?.value ?? 0) - (withheld?.value ?? 0) - (costs?.value ?? 0));
    return { tax: withheld?.value ?? 0, net: paid?.value ?? 0 };
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^Gesamteinträge in CHF/.test(l.text)) {
      set(column(l, 678), tax);
      set(column(l, 798), net);
      continue;
    }
    const currency = l.words.find((w) => w.x0 > 470 && w.x0 < 505 && /^[A-Z]{3}$/.test(w.text))?.text;
    if (!currency || !l.words.some((w) => w.x0 > 420 && w.x0 < 470 && /^\d{2}\.\d{2}\.\d{2}(\d{2})?$/.test(w.text))) continue;
    let entry = settle(l);
    if (currency !== "CHF") {
      const chf = lines[++i] ?? l;
      set(column(chf, 617), Math.round((column(l, 617)?.value ?? 0) * float(column(chf, 561))));
      entry = settle(chf);
    }
    tax += entry.tax;
    net += entry.net;
  }
};

/** One page per currency: each row nets and converts, the "Total" line sums the columns. */
const sqInterest: Rule = (lines) => {
  for (const page of new Set(lines.map((l) => l.page))) {
    const own = lines.filter((l) => l.page === page);
    const currency = own.map((l) => /Währung\s*:\s*([A-Z]{3})/.exec(l.text)?.[1]).find(Boolean);
    const columns = [162, 228, 293, 359, 424, 548];
    const totals = columns.map(() => 0);
    for (const l of own) {
      if (/^\d{2}\.\d{2}\.\d{4}\b/.test(l.text)) {
        const [credit, debit, net, tax, after, chf] = columns.map((x) => column(l, x));
        if (credit && debit && debit.value > credit.value) [credit.value, debit.value] = [debit.value, credit.value];
        set(net, (credit?.value ?? 0) - (debit?.value ?? 0));
        if (tax?.value) tax.value = Math.round((net?.value ?? 0) * 0.35);
        const rest = (net?.value ?? 0) - (tax?.value ?? 0);
        set(after, rest);
        set(chf, currency === "CHF" ? rest : Math.round(rest * float(column(l, 490))));
        columns.forEach((x, i) => (totals[i]! += column(l, x)?.value ?? 0));
      } else if (/^Total\b/.test(l.text)) columns.forEach((x, i) => set(column(l, x), totals[i]!));
    }
  }
};

/** Positions are units × price, converted at their section's rate; sections and the total sum them. */
const sqPortfolio: Rule = (lines) => {
  const start = lines.findIndex((l) => /Asset-Allokation/.test(l.text) && l.words.some((w) => w.x0 > 45 && w.x0 < 60));
  if (start < 0) return;
  const rest = lines.slice(start + 1);
  let currency = "CHF";
  let section = 0;
  let sectionOwn = 0;
  let all = 0;
  for (let i = 0; i < rest.length; i++) {
    const l = rest[i]!;
    if (/^Gesamtvermögen/.test(l.text)) {
      put(l.cells.at(-1), all);
      break;
    }
    const chf = column(l, 779);
    if (!chf) {
      currency = /^\S.* in ([A-Z]{3})$/.exec(l.text)?.[1] ?? currency;
      continue;
    }
    const own = column(l, 630);
    if (/^Total\b/.test(l.text)) {
      put(chf, section);
      put(own, sectionOwn);
      section = sectionOwn = 0;
      continue;
    }
    if (l.words.some((w) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(w.text))) {
      const worthOwn = Math.round(float(column(l, 80)) * float(column(l, 481)) * 100);
      if (currency === "CHF") put(chf, worthOwn);
      else {
        const rate = column(rest.slice(i).find((x) => /^Total\b/.test(x.text)) ?? l, 693);
        put(own, worthOwn);
        put(chf, Math.round(worthOwn * float(rate)));
        sectionOwn += worthOwn;
      }
    } else if (/\bPosition in [A-Z0-9]{2,10}\b/.test(l.text)) put(chf, Math.round(float(own) * float(column(l, 693)) * 100));
    else {
      // Cash prints its own rate.
      const rate = column(l, 693);
      if (own && rate) put(chf, Math.round(float(own) * float(rate) * 100));
    }
    section += chf.value;
    all += chf.value;
  }
};

/** Coins: opening − out + in = closing, exactly; the portfolio repeats the summary; the totals sum the values. */
const revolutCrypto: Rule = (lines) => {
  const coins = new Map<string, { close: Cell; value: number }>();
  const big = (c: Cell) => BigInt(c.value) * 10n ** BigInt(10 - c.dp);
  let section: "summary" | "portfolio" | undefined;
  let opening = 0;
  let closing = 0;
  let held = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.text === "Account summary") section = "summary";
    else if (l.text === "Portfolio breakdown") section = "portfolio";
    const symbol = l.words[0]!.x0 < 70 ? l.words[0]!.text : "";
    if (section === "summary") {
      if (/^Total\b/.test(l.text)) {
        const [first, second] = amounts(l);
        set(first, opening);
        set(second, closing);
        section = undefined;
        continue;
      }
      const out = startingIn(l, 259, 323);
      const into = startingIn(l, 352, 416);
      const open = startingIn(lines[i - 1], 177, 241);
      const close = startingIn(lines[i - 1], 450);
      if (!symbol || !out || !into || !open || !close) continue;
      const dp = Math.max(open.dp, out.dp, into.dp);
      const fit = (q: bigint) => Number(q / 10n ** BigInt(10 - dp));
      if (!close.value) put(out, fit(big(open) + big(into)), dp);
      else if (big(out) >= big(open) + big(into)) put(out, fit((big(open) + big(into)) / 2n), dp);
      put(close, fit(big(open) - big(out) + big(into)), dp);
      const value = startingIn(lines[i + 1], 450)?.value ?? 0;
      opening += startingIn(lines[i + 1], 177, 241)?.value ?? 0;
      closing += value;
      coins.set(symbol, { close, value });
    } else if (section === "portfolio") {
      if (/^Crypto value\b/.test(l.text)) {
        set(last(l), held);
        section = undefined;
        continue;
      }
      const coin = coins.get(symbol);
      if (!coin) continue;
      put(startingIn(l, 221, 295), coin.close.value, coin.close.dp);
      set(startingIn(l, 362, 446), coin.value);
      held += coin.value;
    }
  }
};

/** Parsers the anonymiser supports. Documents without derived figures need no rule. */
export const RULES: Record<string, Rule> = {
  "postfinance.rep": rep,
  "postfinance.kk": kk,
  "postfinance.kk_interest": () => {},
  "postfinance.tax": tax,
  "postfinance.cre": cre,
  "postfinance.dep": dep,
  "ch.lohnausweis": lohnausweis,
  "visana.leistungsabrechnung": visana,
  "swica.leistungsabrechnung": swica,
  "ch.pillar3a": pillar3a,
  "clientis.kontoauszug": kontoauszug,
  "valiant.kontoauszug": kontoauszug,
  "raiffeisen.kontoauszug": kontoauszug,
  "yuh.statement": yuh,
  "swissquote.dividends": sqDividends,
  "swissquote.interest": sqInterest,
  "swissquote.portfolio": sqPortfolio,
  "revolut.crypto": revolutCrypto,
};
