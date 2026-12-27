import { wordLines, type PdfText } from "../../../pdf";
import { box, check, francsOnly, isoDate, namesForeign, rappen, sum, text, total, type Check, type ParsedStatement, type ParsedTxn } from "../../common";
import { detector, type Parser } from "../../contract";

/**
 * A booking line: booking date, an optional purchase date, then the text. Returns the same three
 * groups the old `/^(\d{2}\.\d{2}\.\d{2})\s+(?:(\d{2}\.\d{2}\.\d{2})\s+)?(.*)$/` gave, as a linear scan:
 * that regex backtracks quadratically on long runs of spaces. Like it, a text containing a line
 * break does not match.
 */
export function bookingLine(s: string): [string, string, string | undefined, string] | undefined {
  const DATE = /^\d{2}\.\d{2}\.\d{2}$/;
  const space = (c: string | undefined) => c !== undefined && /\s/.test(c);
  const skip = (i: number) => {
    while (space(s[i])) i++;
    return i;
  };
  const first = s.slice(0, 8);
  if (!DATE.test(first) || !space(s[8])) return undefined;
  let i = skip(8);
  let second: string | undefined;
  const cand = s.slice(i, i + 8);
  if (DATE.test(cand) && space(s[i + 8])) {
    second = cand;
    i = skip(i + 8);
  }
  const text = s.slice(i);
  if (/[\n\r\u2028\u2029]/.test(text)) return undefined;
  return [s, first, second, text];
}

/**
 * "… USD 12.50": a three-letter currency and an amount as the last two whitespace-separated
 * tokens. `index` is where the whitespace before the currency starts. Scans from the end; the
 * equivalent `/\s([A-Z]{3})\s+([\d'.]+\.\d{2})$/` is quadratic on long runs of spaces.
 */
export function foreignTail(s: string): { index: number; currency: string; amount: string } | undefined {
  const space = (c: string | undefined) => c !== undefined && /\s/.test(c);
  let i = s.length;
  while (i > 0 && !space(s[i - 1])) i--;
  const amount = s.slice(i);
  let j = i;
  while (j > 0 && space(s[j - 1])) j--;
  if (j === i || j === 0) return undefined;
  let k = j;
  while (k > 0 && !space(s[k - 1])) k--;
  if (k === 0) return undefined;
  const currency = s.slice(k, j);
  if (!/^[A-Z]{3}$/.test(currency) || !/^[\d'.]+\.\d{2}$/.test(amount)) return undefined;
  return { index: k - 1, currency, amount };
}

const ROUNDING = "card bill balance rounded to 5 Rappen";

/**
 * PostFinance Visa bill (`KK_Abrechnung_*`). Amounts: credits carry a minus,
 * charges none (the bill's own footnote); we store money out as negative.
 */
export function parseKk(pdf: PdfText): ParsedStatement {
  let account = "";
  let periodStart: string | undefined;
  let periodEnd: string | undefined;
  let summary: number[] | undefined;
  let section: "none" | "payments" | "txns" = "none";
  let totalPayments: number | undefined;
  const txns: ParsedTxn[] = [];
  let cur: ParsedTxn | undefined;
  let amountX = 480;
  let sawSummaryHeader = false;
  const paymentSet = new Set<ParsedTxn>();
  /** Prepaid card ("Übersicht"): balance is money held and charges print negative. */
  let prepaid = false;
  const periods = new Set<string>();
  const accounts = new Set<string>();
  /** Headings naming another currency: the card's account or its amount column is then not in francs. */
  let foreign = 0;

  for (const line of wordLines(pdf.words)) {
    const lt = text(line);
    const acct = /^Kartenkonto\s+([\d ]{12,})$/.exec(lt);
    if (acct && !account) account = acct[1]!.replace(/\s/g, "");
    const per = /^(?:Rechnungs|Übersichts)periode\s+(\S+)\s+–\s+(\S+)/.exec(lt);
    if (per) [periodStart, periodEnd] = [isoDate(per[1]!), isoDate(per[2]!)];
    if (per) periods.add(`${periodStart} ${periodEnd}`);
    if (acct) accounts.add(acct[1]!.replace(/\s/g, ""));
    if (!summary && /^-?[\d'.]+\.\d{2}(\s+-?[\d'.]+\.\d{2}){2,}/.test(lt) && sawSummaryHeader) {
      summary = lt.split(/\s+/).map((s) => rappen(s)!).filter((n) => n !== undefined);
    }
    if (/Saldo letzte (Rechnung|Übersicht)/.test(lt)) {
      sawSummaryHeader = true;
      prepaid = /Übersicht/.test(lt);
    }

    if (/^Ihre Zahlungen/.test(lt)) section = "payments";
    else if (/^Transaktionen\b/.test(lt)) section = "txns";
    if ((/Betrag in |Währung/.test(lt) || (section === "none" && /Saldo|Kartenkonto/.test(lt))) && namesForeign(lt)) foreign++;
    if (/Betrag in CHF/.test(lt)) {
      amountX = line.find((w) => /Betrag/.test(w.text))!.x0;
      continue;
    }
    if (section === "none" || /^(Buchung|Übertrag|¹|²|Seite)/.test(lt)) continue;

    const chfWs = line.filter((w) => w.x0 >= amountX - 10);
    const restWs = line.filter((w) => w.x0 < amountX - 10);
    const chf = chfWs.length ? rappen(chfWs.map((w) => w.text).join("")) : undefined;
    const rest = text(restWs);

    if (/^Total Zahlungen/.test(rest)) {
      totalPayments = chf;
      cur = undefined;
      continue;
    }
    if (/^Total\b/.test(rest)) {
      cur = undefined;
      continue;
    }
    const sign = prepaid ? 1 : -1;
    const m = bookingLine(rest);
    if (m && chf !== undefined) {
      const foreign = foreignTail(m[3]!);
      cur = {
        date: isoDate(m[1]!)!,
        purchaseDate: m[2] ? isoDate(m[2]) : undefined,
        amount: sign * chf,
        currency: "CHF",
        text: foreign ? m[3]!.slice(0, foreign.index).trim() : m[3]!,
        details: [],
        boxes: [box(line)],
      };
      if (foreign) cur.foreign = { currency: foreign.currency, amount: rappen(foreign.amount)! };
      txns.push(cur);
      if (section === "payments") paymentSet.add(cur);
      continue;
    }
    if (cur && rest) {
      cur.boxes.push(box(line));
      const rate = /^Kurs\s+([\d.]+)/.exec(rest);
      const fee = /^Bearbeitungszuschlag.*CHF\s+([\d'.]+\.\d{2})$/.exec(rest);
      if (rate && cur.foreign) cur.foreign.rate = Number(rate[1]);
      else if (fee && cur.foreign) cur.foreign.fee = rappen(fee[1]!);
      else if (!cur.categoryHint && !cur.foreign?.rate && cur.details.length === 0) cur.categoryHint = rest;
      else cur.details.push(rest);
    }
  }

  // summary: [Saldo letzte, Total Zahlungen, Total Transaktionen, Saldo neue, Mindestzahlung, Bonus]
  const [last, pay, tx, next] = summary ?? [];
  const payments = txns.filter((t) => paymentSet.has(t));
  const charges = txns.filter((t) => !payments.includes(t));
  const s = prepaid ? 1 : -1;
  const checks: Check[] = [
    // Four figures at least: without the new balance it would default to 0.
    check("summary found", 1, next !== undefined ? 1 : 0, "count"),
    // The new balance is rounded to 5 Rappen (Swiss cash rounding): 329.69 prints as 329.70.
    // The sum is rounded before comparing, so no difference is accepted on top.
    { ...total("previous + payments + transactions = new (5 Rp. rounding)", next ?? 0, round5((last ?? 0) + (pay ?? 0) + (tx ?? 0)), "money"), tolerance: { rappen: 0, reason: ROUNDING } },
    total("payments = Total Zahlungen", s * (totalPayments ?? pay ?? 0), sum(payments.map((t) => t.amount)), "money"),
    total("transactions = Total Transaktionen", s * (tx ?? 0), sum(charges.map((t) => t.amount)), "money"),
  ];
  // Only the first summary is read: another bill's lines would be booked under it.
  const bills = Math.max(periods.size, accounts.size);
  if (bills > 1) checks.push(check("one bill per document", 1, bills, "count"));
  checks.push(...francsOnly(foreign));
  // A credit card balance is debt (stored negative); a prepaid balance is money held.
  return {
    kind: "card",
    account,
    periodStart,
    periodEnd,
    opening: s * (last ?? 0),
    closing: s * (next ?? 0),
    txns,
    checks,
    reconciled: checks.every((k) => k.ok),
  };
}

const round5 = (r: number) => Math.round(r / 5) * 5;

export const parser: Parser = {
  id: "postfinance.kk",
  kind: "kk",
  institution: "PostFinance",
  country: "CH",
  docType: "card",
  detect: detector(
    (name) => name.startsWith("KK_Abrechnung"),
    (page1) => page1.some((l) => /^(Rechnungs|Übersichts)periode/.test(l)),
  ),
  parse: (doc) => parseKk(doc.pdf!),
};
