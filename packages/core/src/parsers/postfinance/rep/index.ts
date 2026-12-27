import { wordLines, type PdfText, type Word } from "../../../pdf";
import { box, check, francsOnly, isoDate, joinThousands, namesForeign, rappen, sum, text, total, type ParsedStatement, type ParsedTxn } from "../../common";
import { detector, type Parser } from "../../contract";

/**
 * The header row "Datum … Gutschrift … Lastschrift". Three indexOf calls instead of
 * `/^Datum\b.*Gutschrift.*Lastschrift/`, which is quadratic on many repetitions of "Gutschrift".
 */
export function isStatementHeader(line: string): boolean {
  if (!line.startsWith("Datum") || /\w/.test(line[5] ?? "")) return false;
  const g = line.indexOf("Gutschrift", 5);
  return g >= 0 && line.indexOf("Lastschrift", g + "Gutschrift".length) >= 0;
}

/**
 * PostFinance account statement (Kontoauszug, `REP_*`).
 *
 * Columns are found from the header row on each page; an amount belongs to the
 * column whose header it is right-aligned under. A line with an amount starts
 * a booking (the date carries over when omitted); a line with only text is a
 * detail of the booking above.
 */
export function parseRep(pdf: PdfText): ParsedStatement {
  type Col = "credit" | "debit" | "valuta" | "saldo";
  let cols: { name: Col; x1: number }[] = [];
  let textX = 110;
  let headerSeen = false;
  let date: string | undefined;
  let opening: number | undefined;
  let closing: number | undefined;
  let totals: { credit: number; debit: number } | undefined;
  let account = "";
  let periodStart: string | undefined;
  let periodEnd: string | undefined;
  const txns: ParsedTxn[] = [];
  let cur: ParsedTxn | undefined;
  let page = 0;
  let proof = false;
  let afterClosing = false;
  const periods = new Set<string>();
  // Lines naming another currency: above the table, in its header and on the balance rows.
  let foreign = 0;
  let foreignAbove = 0;
  let headed = false;

  for (const line of wordLines(pdf.words)) {
    const lt = text(line);
    if (line[0]!.page !== page) {
      page = line[0]!.page;
      headerSeen = false;
      cur = undefined;
      headed = false;
      foreignAbove = 0;
    }
    // Above the table it counts once the page turns out to have one.
    if (!headed && namesForeign(lt)) foreignAbove++;
    if (/^Buchungsnachweis/.test(lt)) proof = true;
    const iban = /^IBAN\s*(CH[\d ]+)/.exec(lt);
    if (iban && !account) account = iban[1]!.replace(/\s/g, "");
    const per = /Kontoauszug\s+(\d{2}\.\s?\d{2}\.\s?\d{4})\s*-\s*(\d{2}\.\s?\d{2}\.\s?\d{4})/.exec(lt);
    if (per) [periodStart, periodEnd] = [isoDate(per[1]!), isoDate(per[2]!)];
    // Page headings only: a booking's text may name another statement's period.
    if (per && !headerSeen) periods.add(`${periodStart} ${periodEnd}`);

    if (isStatementHeader(lt)) {
      if (!headed) foreign += foreignAbove;
      else if (namesForeign(lt)) foreign++;
      headed = true;
      const at = (label: string) => line.find((w) => w.text.startsWith(label));
      const found: [Col, string, number][] = [
        ["credit", "Gutschrift", 0],
        ["debit", "Lastschrift", 0],
        ["valuta", "Valuta", 30],
        ["saldo", "Saldo", 0],
      ];
      cols = found.flatMap(([name, label, dx]) => {
        const w = at(label);
        return w ? [{ name, x1: w.x1 + dx }] : [];
      });
      textX = (at("Text")?.x0 ?? 112) - 2;
      headerSeen = true;
      continue;
    }
    if (!headerSeen) continue;
    if (/^Bitte überprüfen|^Freundliche/.test(lt)) {
      headerSeen = false;
      continue;
    }

    // Split the line into date / text / column cells.
    const dateWs: Word[] = [];
    const textWs: Word[] = [];
    const cells: Record<Col, Word[]> = { credit: [], debit: [], valuta: [], saldo: [] };
    const firstCol = cols[0]!.x1 - 70;
    for (const w of joinThousands(line)) {
      if (w.x1 <= textX) dateWs.push(w);
      else if (w.x0 < firstCol) textWs.push(w);
      else {
        const c = cols.reduce((a, b) => (Math.abs(b.x1 - w.x1) < Math.abs(a.x1 - w.x1) ? b : a));
        cells[c.name].push(w);
      }
    }
    const d = isoDate(text(dateWs));
    if (d) date = d;
    const amt = (c: Col) => (cells[c].length ? rappen(cells[c].map((w) => w.text).join("")) : undefined);
    const credit = amt("credit");
    const debit = amt("debit");
    const saldo = amt("saldo");
    const label = text(textWs);
    // A second header line, or a row of the balances; a booking's own lines may name any currency.
    if ((opening === undefined && !txns.length || /^(Kontostand|Total\b)/.test(label)) && namesForeign(lt)) foreign++;

    if (/^Kontostand/.test(label)) {
      if (saldo === undefined) continue;
      if (opening === undefined && txns.length === 0) opening = saldo;
      else {
        closing = saldo;
        afterClosing = false;
      }
      cur = undefined;
      continue;
    }
    if (/^Total\b/.test(label)) {
      totals = { credit: credit ?? 0, debit: debit ?? 0 };
      cur = undefined;
      continue;
    }
    if (/^Übertrag/.test(label)) continue;

    if ((credit !== undefined || debit !== undefined) && date) {
      cur = {
        date,
        valueDate: isoDate(cells.valuta.map((w) => w.text).join("")),
        amount: (credit ?? 0) - (debit ?? 0),
        currency: "CHF",
        text: label,
        details: [],
        boxes: [box(line)],
      };
      txns.push(cur);
      if (closing !== undefined) afterClosing = true;
    } else if (cur && label) {
      cur.details.push(label);
      cur.boxes.push(box(line));
    }
  }

  if (proof) {
    // A single-booking confirmation: no balances; it is matched to the statement row later.
    const checks = [check("exactly one booking", 1, txns.length, "count")];
    return { kind: "account", proof: true, account, opening: 0, closing: 0, txns, checks, reconciled: checks[0]!.ok };
  }
  const o = opening ?? 0;
  const c = closing ?? o;
  const checks = [total("opening + bookings = closing", c - o, sum(txns.map((t) => t.amount)), "money")];
  if (totals) {
    checks.push(total("credits = Total", totals.credit, sum(txns.filter((t) => t.amount > 0).map((t) => t.amount)), "money"));
    checks.push(total("debits = Total", totals.debit, -sum(txns.filter((t) => t.amount < 0).map((t) => t.amount)), "money"));
  }
  if (opening === undefined) checks.push(check("opening balance found", 1, 0, "count"));
  // Without it `c - o` is 0, which bookings that net to zero would pass: a truncated file.
  if (closing === undefined) checks.push(check("closing balance found", 1, 0, "count"));
  // The list goes on past the last balance: the rest of it, and its own closing, are missing.
  if (afterClosing) checks.push(check("no bookings after the closing balance", 1, 0, "count"));
  if (periods.size > 1) checks.push(check("one statement per document", 1, periods.size, "count"));
  checks.push(...francsOnly(foreign));
  return {
    kind: "account",
    account,
    periodStart,
    periodEnd,
    opening: o,
    closing: c,
    txns,
    checks,
    reconciled: checks.every((k) => k.ok),
  };
}

export const parser: Parser = {
  id: "postfinance.rep",
  kind: "rep",
  institution: "PostFinance",
  country: "CH",
  docType: "statement",
  detect: detector(
    (name) => name.startsWith("REP_"),
    (page1) => page1.some((l) => /^Buchungsnachweis/.test(l) || /Kontoauszug\s+\d{2}\./.test(l)),
  ),
  parse: (doc) => parseRep(doc.pdf!),
};
