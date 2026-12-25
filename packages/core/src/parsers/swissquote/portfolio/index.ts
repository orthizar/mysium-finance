import type { PdfText, Word } from "../../../pdf";
import { box, check, closeEnough, decimal, evidence, isoDate, sum, text, total, type Check, type ParsedEvidence, type ParsedHolding } from "../../common";
import type { Parser } from "../../contract";
import { cell, detectBy, lines } from "../common";

const PRECISION = { rappen: 0, reason: "units, price and rate are printed rounded" };

/** Digits after the point, as printed. */
const decimals = (s: string | undefined) => s?.split(".")[1]?.length ?? 0;
/** A coin price has six decimals; fewer printed means trailing zeros were dropped. */
const PRICE_DECIMALS = 6;

/** A security listed twice (two rows of one ISIN) is one position: holdings are kept once per ISIN and date. */
function merged(rows: ParsedHolding[]): ParsedHolding[] {
  const out = new Map<string, ParsedHolding>();
  for (const h of rows) {
    const first = out.get(h.isin);
    if (!first) out.set(h.isin, h);
    else out.set(h.isin, { ...first, units: Math.round((first.units + h.units) * 1e6) / 1e6, value: first.value + h.value });
  }
  return [...out.values()];
}

/** Right edges of the columns, A4 landscape. */
const X = { units: 80, price: 481, own: 630, rate: 693, chf: 779 };

/** A franc figure to Rappen. This table drops trailing zeros ("12.5"), which common.rappen refuses. */
function francs(s: string): number | undefined {
  const m = /^(-?)([\d'’]+)(?:\.(\d{1,2}))?$/.exec(s);
  return m ? (m[1] ? -1 : 1) * (Number(m[2]!.replace(/['’]/g, "")) * 100 + Number((m[3] ?? "").padEnd(2, "0"))) : undefined;
}

/**
 * Portfolio valuation ("Portfolio-Wertentwicklung"). Positions become holdings; cash is the account
 * statement's and only checked. Every row must add up to its section and to the total assets.
 */
export function parsePortfolio(pdf: PdfText): ParsedEvidence {
  const ls = lines(pdf);
  const lt = ls.map(text);
  const date = isoDate(/Wertentwicklung per (\d{2}\.\d{2}\.\d{4})/.exec(lt.join("\n"))?.[1] ?? "");
  const holdings: ParsedHolding[] = [];
  const checks: Check[] = [];
  const amount = (l: Word[], x1: number) => francs(cell(l, x1) ?? "");
  // The allocation table's heading; the table of contents names it too, further right.
  const start = ls.findIndex((l) => /Asset-Allokation/.test(text(l)) && l.some((w) => w.x0 > 45 && w.x0 < 60));
  let currency = "CHF";
  let section = 0;
  let all = 0;
  let cash = 0;
  let unknown = 0;
  let bad = 0;
  let assets: number | undefined;
  for (const l of start < 0 ? [] : ls.slice(start + 1)) {
    const t = text(l);
    // The grand total is set larger than the rows, so it does not end where the column does.
    if (/^Gesamtvermögen/.test(t)) {
      assets = francs(l.at(-1)!.text);
      break;
    }
    const value = amount(l, X.chf);
    if (value === undefined) {
      // "Anlagefonds in EUR": the currency of the rows that follow.
      currency = /^\S.* in ([A-Z]{3})$/.exec(t)?.[1] ?? currency;
      continue;
    }
    if (/^Total\b/.test(t)) {
      checks.push(total("rows of a section = its total", value, section, "money"));
      section = 0;
      continue;
    }
    section += value;
    all += value;
    const isin = l.find((w) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(w.text));
    const coin = /\bPosition in ([A-Z0-9]{2,10})\b/.exec(t)?.[1];
    if (isin) {
      const units = decimal(cell(l, X.units) ?? "");
      const price = decimal(cell(l, X.price) ?? "");
      const own = currency === "CHF" ? value : amount(l, X.own);
      if (units === undefined || price === undefined || own === undefined || !closeEnough(units, price, own, 4, 3)) bad++;
      holdings.push({ date: date ?? "", isin: isin.text, name: text(l.filter((w) => w.x0 > X.units && w.x1 < isin.x0)), currency, units: units ?? 0, price: price ?? 0, value, box: box(l) });
    } else if (coin) {
      // A coin row: the value column holds the units, the rate column the CHF price.
      const printed = cell(l, X.own);
      const units = decimal(printed ?? "");
      const price = decimal(cell(l, X.rate) ?? "");
      const unitsDp = decimals(printed);
      if (units === undefined || price === undefined || !closeEnough(units, price, value, unitsDp, Math.max(decimals(cell(l, X.rate)), PRICE_DECIMALS))) bad++;
      // Half a step of the printed units must be worth no more than a Rappen, or a new price times
      // these units would be guesswork: such a position keeps the printed value ("crypto-value:" takes no price).
      const revaluable = price !== undefined && price * 0.5 * 10 ** -unitsDp <= 0.01;
      holdings.push({ date: date ?? "", isin: `${revaluable ? "crypto" : "crypto-value"}:${coin}`, name: coin, currency: "CHF", units: units ?? 0, price: price ?? 0, value, box: box(l) });
    } else if (/\bKontokorrent\b/.test(t)) cash += value;
    else unknown++;
  }
  checks.push(
    total("all rows = total assets", assets ?? -1, all, "money"),
    total("cash + positions = total assets", assets ?? -1, cash + sum(holdings.map((h) => h.value)), "money"),
    check("valuation date found", 1, date ? 1 : 0, "count"),
    check("rows that are neither cash nor a position", 0, unknown, "count"),
    { ...check("positions whose units × price differ from the value", 0, bad, "count"), tolerance: PRECISION },
  );
  return evidence("sq_portfolio", checks, {
    date,
    // The account number, not the IBAN: it is what an e-tax statement calls the depot.
    account: lt.map((t) => /^Kontonummer\s+(\d+)$/.exec(t)?.[1]).find(Boolean),
    fields: { liquidity: cash, total: assets ?? 0 },
    holdings: merged(holdings),
  });
}

export const parser: Parser = {
  id: "swissquote.portfolio",
  kind: "sq_portfolio",
  institution: "Swissquote",
  country: "CH",
  docType: "evidence",
  detect: detectBy(/^(FO_EST\b|Portfolio.{1,3}performance)/i, /^Portfolio-Wertentwicklung per /),
  parse: (doc) => parsePortfolio(doc.pdf!),
};
