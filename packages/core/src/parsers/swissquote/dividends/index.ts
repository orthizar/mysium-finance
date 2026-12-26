import type { PdfText, Word } from "../../../pdf";
import { box, check, decimal, evidence, isoDate, rappen, sum, text, type Check, type ParsedEvidence, type ParsedTrade } from "../../common";
import type { Parser } from "../../contract";
import { cell, detectBy, iban, lines } from "../common";

/** The bank's own rounding, as on PostFinance's custody fee: the only way a total differs from its lines. */
const PRINTED_ROUNDED = "each line is rounded on its own while the bank totals unrounded values";

/** Right edges of the columns, A4 landscape. */
const X = { units: 342, payout: 399, rate: 561, gross: 617, tax: 678, costs: 732, net: 798 };

const money = (l: Word[], x1: number) => rappen(cell(l, x1) ?? "");
const currency = (l: Word[]) => l.find((w) => w.x0 > 470 && w.x0 < 505 && /^[A-Z]{3}$/.test(w.text))?.text;

/**
 * Coupon, dividend and withholding-tax statement. The payments are already credited on the account
 * statement, so this is evidence: one distribution per entry, in CHF.
 */
export function parseDividends(pdf: PdfText): ParsedEvidence {
  const ls = lines(pdf);
  const trades: ParsedTrade[] = [];
  const problems = { columns: 0, isin: 0, conversion: 0 };
  let security: { isin?: string; name?: string } = {};
  let totals: Word[] | undefined;
  let totalLines = 0;
  // Every line with an amount in the net column must be read, as an entry or its conversion.
  const read = new Set<number>();
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]!;
    if (/^Gesamteinträge in CHF/.test(text(l))) {
      totals = l;
      totalLines++;
      continue;
    }
    // A security is named on its first entry only.
    const isin = l.find((w) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(w.text) && w.x0 < 245);
    if (isin) security = { isin: isin.text, name: text(l.filter((w) => w.x1 <= isin.x0)) || undefined };
    const date = isoDate(l.find((w) => w.x0 > 420 && w.x0 < 470)?.text ?? "");
    const ccy = currency(l);
    if (!date || !ccy) continue;
    read.add(i);
    // A foreign payment is followed by the line that converts it to CHF.
    let chf = l;
    if (ccy !== "CHF") {
      chf = ls[i + 1] ?? [];
      const foreign = money(l, X.gross);
      const rate = decimal(cell(chf, X.rate) ?? "");
      const converted = money(chf, X.gross);
      if (currency(chf) !== "CHF" || foreign === undefined || rate === undefined || converted === undefined || Math.abs(Math.round(foreign * rate) - converted) > 1) problems.conversion++;
      read.add(++i);
    }
    const gross = money(chf, X.gross);
    const tax = money(chf, X.tax);
    const costs = money(chf, X.costs);
    const net = money(chf, X.net);
    const units = decimal(cell(l, X.units) ?? "");
    if (gross === undefined || tax === undefined || costs === undefined || net === undefined || units === undefined || gross - tax - costs !== net) {
      problems.columns++;
      continue;
    }
    if (!security.isin) problems.isin++;
    trades.push({ kind: "distribution", date, ...security, units, price: ccy === "CHF" ? decimal(cell(l, X.payout) ?? "") : undefined, gross, commission: costs, tax, total: net, box: box(l) });
  }
  const unread = ls.filter((l, i) => !read.has(i) && l !== totals && money(l, X.net) !== undefined).length;
  // One entry is its own total. More may differ by the one Rappen seen on real statements.
  const slack = trades.length > 1 ? 1 : 0;
  const against = (name: string, x1: number, actual: number): Check => {
    const expected = totals ? money(totals, x1) : undefined;
    return { name, expected: expected ?? 0, actual, unit: "money", ok: expected !== undefined && Math.abs(expected - actual) <= slack, kind: "total", tolerance: { rappen: slack, reason: PRINTED_ROUNDED } };
  };
  const checks: Check[] = [
    against("withholding tax of the entries = printed total", X.tax, sum(trades.map((t) => t.tax))),
    against("net of the entries = printed total", X.net, sum(trades.map((t) => t.total))),
    check("one total line", 1, totalLines, "count"),
    check("lines with an amount that were not read", 0, unread, "count"),
    check("entries whose columns do not add up", 0, problems.columns, "count"),
    check("entries without a security", 0, problems.isin, "count"),
    check("foreign entries that do not convert", 0, problems.conversion, "count"),
  ];
  const lt = ls.map(text);
  const period = /vom (\d{2}\.\d{2}\.\d{4}) bis (\d{2}\.\d{2}\.\d{4})/.exec(lt.join("\n"));
  const periodEnd = isoDate(period?.[2] ?? "");
  return evidence("sq_dividends", checks, {
    date: periodEnd,
    account: iban(lt),
    fields: {
      periodStart: isoDate(period?.[1] ?? "") ?? "",
      periodEnd: periodEnd ?? "",
      grossRevenue: sum(trades.map((t) => t.gross)),
      taxWithheld: sum(trades.map((t) => t.tax)),
      netRevenue: sum(trades.map((t) => t.total)),
    },
    trades,
  });
}

export const parser: Parser = {
  id: "swissquote.dividends",
  kind: "sq_dividends",
  institution: "Swissquote",
  country: "CH",
  docType: "tax",
  detect: detectBy(/^(CN_AVI\b|Withholding.{1,3}tax)/i, /^Kupon-\/Dividenden- und Quellensteuerauszug/),
  parse: (doc) => parseDividends(doc.pdf!),
};
