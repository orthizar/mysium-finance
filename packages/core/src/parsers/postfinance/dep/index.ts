import { wordLines, type PdfText, type Word } from "../../../pdf";
import {
  amounts,
  box,
  check,
  closeEnough,
  decimal,
  evidence,
  isoDate,
  joinThousands,
  lastAmount,
  sum,
  text,
  total as totalCheck,
  type Check,
  type ParsedEvidence,
  type ParsedHolding,
  type ParsedTrade,
} from "../../common";
import { detector, type Parser } from "../../contract";

/** Yes/no checks: the allowance is inside closeEnough (common.ts), none is added here. */
const PRECISION = { rappen: 0, reason: "units and price are printed rounded" };
const FEE_ROUNDING = "custody fee lines rounded one by one, up to half a Rappen each";

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

/**
 * PostFinance fund depot documents (`DEP_*`). One prefix, seven layouts,
 * told apart by their title. Every cash movement here is also a booking in the
 * monthly account statement, so this returns evidence: trades and holdings.
 */
export function parseDep(pdf: PdfText): ParsedEvidence {
  const lt = wordLines(pdf.words).map(text);
  let r = parseLayout(pdf);
  const count = documents(r.doc, lt);
  if (count > 1) r = { ...r, checks: [...r.checks, check("one document per file", 1, count, "count")], reconciled: false };
  const depots = new Set(depotNumbers(lt).map((n) => n.replace(/\D/g, "")));
  if (depots.size > 1) r = { ...r, checks: [...r.checks, check("one depot per file", 1, depots.size, "count")], reconciled: false };
  const account = depotNumber(lt);
  return account ? { ...r, account } : r;
}

/** The date reader's lines: "Datum:" anywhere in them. */
const DATUM = /\bDatum:/;
const DATE_LINE = /\bDatum:\D*(\d{2}\.\d{2}\.\d{4})/;
const ISIN_LINE = /^ISIN\s+([A-Z]{2}[A-Z0-9]{9}\d)/;

/** Per layout, the lines it reads one of. The e-tax statement reads none. */
const READ_ONCE: Record<string, RegExp[]> = {
  dep_buy: [DATE_LINE, ISIN_LINE, /^Kurswert\b(.*\d\.\d{2})/],
  dep_reinvest: [DATE_LINE, ISIN_LINE, /^Kurswert\b(.*\d\.\d{2})/],
  dep_distribution: [DATE_LINE, ISIN_LINE],
  dep_fee: [DATE_LINE],
  dep_holdings: [/^Depotauszug\b.*per (\d{2}\.\d{2}\.\d{4})/],
};

/**
 * Each layout reads the first position or list only. A second value of a line it reads means a
 * second document follows, which would be dropped unseen.
 */
function documents(layout: string, lt: string[]): number {
  const distinct = (re: RegExp) => {
    // Dates are compared under the same label only: "Valuta-Datum:" is not the document's date.
    const byLabel = new Map<string, Set<string>>();
    for (const l of lt) {
      const value = re.exec(l)?.[1];
      if (value === undefined) continue;
      const label = re === DATE_LINE ? l.slice(0, l.search(DATUM)) : "";
      byLabel.set(label, (byLabel.get(label) ?? new Set()).add(value));
    }
    return Math.max(0, ...[...byLabel.values()].map((s) => s.size));
  };
  return Math.max(0, ...(READ_ONCE[layout] ?? []).map(distinct));
}

/**
 * The depot number, when a line says "Depot-Nr.: 123.456" (also "Depotnummer", "Depot Nr"),
 * a token of digits joined by single "." or "-", so a date or number after it is never part of it.
 * The fund documents print "Depot 12-345678-9" without such a label: only that exact shape counts
 * there. "Depotauszug" and "Depotgebühren" never match.
 */
export function depotNumber(lines: string[]): string | undefined {
  return depotNumbers(lines)[0];
}

function depotNumbers(lines: string[]): string[] {
  const res = [/\bDepot[-\s]?(?:Nr\.?|nummer)\s*:?\s*(\d+(?:[.-]\d+)*)(?![\d.-]*\d)/gi, /\bDepot\s+(\d{2}-\d{6}-\d)(?![\d.-]*\d)/g];
  return lines.flatMap((l) => res.flatMap((re) => [...l.matchAll(re)].map((m) => m[1]!)));
}

function parseLayout(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const lt = ls.map(text);
  const title = lt.find((t) => /^(Transaktionsabrechnung|Ausschüttung|Gebührenbelastung|Depotauszug|E-Steuerauszug)/.test(t)) ?? "";
  const dateLine = lt.find((t) => /^Datum:/.test(t)) ?? lt.find((t) => DATUM.test(t)) ?? "";
  const date = isoDate(/(\d{2}\.\d{2}\.\d{4})/.exec(dateLine)?.[1] ?? "") ?? "";
  const at = (re: RegExp) => ls.find((l) => re.test(text(l)));

  if (/^Transaktionsabrechnung/.test(title)) return trade(ls, title, date, at);
  if (/^Ausschüttung/.test(title)) return distribution(ls, date, at);
  if (/^Gebührenbelastung/.test(title)) return fees(ls, date, at);
  if (/^Depotauszug/.test(title)) return holdings(ls, title);
  if (/^E-Steuerauszug/.test(title)) {
    const year = /E-Steuerauszug (\d{4})/.exec(title)?.[1] ?? "";
    return evidence("dep_tax", [check("tax statement year found", 1, year ? 1 : 0, "count")], { date, fields: { year } });
  }
  return evidence("dep_unknown", [check("known fund document layout", 1, 0, "count")], { fields: { title } });
}

type At = (re: RegExp) => Word[] | undefined;

/** Savings plan, subscription or reinvestment: one position bought. */
function trade(ls: Word[][], title: string, date: string, at: At): ParsedEvidence {
  const header = ls.findIndex((l) => /^Position\b.*Anteile/.test(text(l)));
  const pos = joinThousands(ls[header + 1] ?? []);
  const nums = pos.filter((w) => decimal(w.text) !== undefined && w.x0 > 300);
  const name = text(pos.filter((w) => w.x0 < 300));
  const units = decimal(nums[0]?.text ?? "");
  const price = decimal(nums.at(-1)?.text ?? "");
  const isin = /ISIN\s+(\S+)/.exec(text(at(/^ISIN\b/) ?? []))?.[1];
  const kurswert = lastAmount(at(/^Kurswert/) ?? []) ?? 0;
  const commission = lastAmount(at(/^Kommission/) ?? []) ?? 0;
  const total = lastAmount(at(/^Total\b/) ?? []) ?? 0;
  const kind: ParsedTrade["kind"] = /Wiederanlage/.test(title) ? "reinvest" : "buy";
  const checks: Check[] = [
    check("position found", 1, units !== undefined && price !== undefined && !!isin ? 1 : 0, "count"),
    { ...check("units × price = Kurswert (rounding)", 1, units !== undefined && price !== undefined && closeEnough(units, price, kurswert) ? 1 : 0, "count"), tolerance: PRECISION },
    totalCheck("Kurswert + Kommission = Total", total, kurswert + commission, "money"),
  ];
  return evidence(`dep_${kind}`, checks, {
    date,
    fields: { title },
    trades: [{ kind, date, isin, name, units, price, gross: kurswert, commission, tax: 0, total: -total, box: pos.length ? box(pos) : undefined }],
  });
}

/** A fund distribution, net of Swiss withholding tax. */
function distribution(ls: Word[][], date: string, at: At): ParsedEvidence {
  const isinIdx = ls.findIndex((l) => /^ISIN\b/.test(text(l)));
  const pos = ls[isinIdx - 1] ?? [];
  const units = decimal(pos.at(-1)?.text ?? "");
  const name = text(pos.slice(0, -1));
  const isin = /ISIN\s+(\S+)/.exec(text(ls[isinIdx] ?? []))?.[1];
  const exec = isoDate(/(\d{2}\.\d{2}\.\d{4})/.exec(text(at(/^Ausführung/) ?? []))?.[1] ?? "") ?? date;
  // The rate row, not the page title, which is also "Ausschüttung".
  const rate = decimal(amounts(at(/^Ausschüttung\s+[A-Z]{3}\s/) ?? [])[0]?.w.text ?? "");
  const gross = lastAmount(at(/^Betrag\b/) ?? []) ?? 0;
  const tax = lastAmount(at(/^Verrechnungssteuer/) ?? []) ?? 0;
  const total = lastAmount(at(/^Total\b/) ?? []) ?? 0;
  const checks = [
    { ...check("units × rate = Betrag (rounding)", 1, units !== undefined && rate !== undefined && closeEnough(units, rate, gross) ? 1 : 0, "count"), tolerance: PRECISION },
    totalCheck("Betrag − Verrechnungssteuer = Total", total, gross - tax, "money"),
  ];
  return evidence("dep_distribution", checks, {
    date: exec,
    trades: [{ kind: "distribution", date: exec, isin, name, units, price: rate, gross, commission: 0, tax, total, box: pos.length ? box(pos) : undefined }],
  });
}

/** Quarterly custody fee: monthly lines plus VAT. */
function fees(ls: Word[][], date: string, at: At): ParsedEvidence {
  const start = ls.findIndex((l) => text(l) === "Depotgebühren");
  const end = ls.findIndex((l) => /^Depotgebühren inkl\. MWST/.test(text(l)));
  const parts = ls.slice(start + 1, end).map(lastAmount).filter((n): n is number => n !== undefined);
  const incl = lastAmount(ls[end] ?? []) ?? 0;
  const total = lastAmount(at(/^Total\b/) ?? []) ?? 0;
  // Each line is rounded on its own while the bank totals unrounded values, so
  // the sum may differ by up to half a Rappen per line (seen: 4.69 vs 4.68).
  const drift = Math.abs(sum(parts) - incl);
  const checks = [
    { name: "months + MWST = Depotgebühren inkl. MWST (±½ Rp. per line)", expected: incl, actual: sum(parts), unit: "money" as const, ok: drift <= Math.ceil(parts.length / 2), kind: "total" as const, tolerance: { rappen: Math.ceil(parts.length / 2), reason: FEE_ROUNDING } },
    totalCheck("Total = Depotgebühren inkl. MWST", total, incl, "money"),
  ];
  // Both default to 0, so a document cut off before them would add up as a fee of nothing.
  const printed = lastAmount(ls[end] ?? []) !== undefined && lastAmount(at(/^Total\b/) ?? []) !== undefined;
  if (!printed) checks.push({ ...check("fee totals found", 1, 0, "count"), kind: "total" });
  return evidence("dep_fee", checks, {
    date,
    trades: [{ kind: "fee", date, gross: incl, commission: 0, tax: 0, total: -total }],
  });
}

/** Holdings statement: the position list must add up to its total and to the performance end value. */
function holdings(ls: Word[][], title: string): ParsedEvidence {
  const date = isoDate(/per (\d{2}\.\d{2}\.\d{4})/.exec(title)?.[1] ?? "") ?? "";
  const start = ls.findIndex((l) => /^Positionsliste/.test(text(l)));
  const out: ParsedHolding[] = [];
  let listTotal: number | undefined;
  for (const raw of ls.slice(start + 1)) {
    const l = joinThousands(raw);
    const t = text(l);
    if (/^Total\b/.test(t)) {
      listTotal = amounts(l)[0]?.r;
      break;
    }
    if (!ISIN.test(l[0]?.text ?? "")) continue;
    const ccyIdx = l.findIndex((w) => /^[A-Z]{3}$/.test(w.text));
    const nums = l.slice(ccyIdx + 1).filter((w) => decimal(w.text) !== undefined);
    // Anzahl, Einstandspreis, Marktkurs, [Kursdatum is not a decimal], Marktwert, Marktwert CHF, Anteil, Performance
    out.push({
      date,
      isin: l[0]!.text,
      name: text(l.slice(1, ccyIdx)),
      currency: l[ccyIdx]?.text ?? "CHF",
      units: decimal(nums[0]?.text ?? "") ?? 0,
      price: decimal(nums[2]?.text ?? "") ?? 0,
      value: Math.round((decimal(nums[4]?.text ?? "") ?? 0) * 100),
      box: box(l),
    });
  }
  const end = ls.find((l) => /^Endwert\b/.test(text(l)));
  const endValue = end ? amounts(end)[0]?.r : undefined;
  const checks: Check[] = [
    totalCheck("positions = Total", listTotal ?? -1, sum(out.map((h) => h.value)), "money"),
    ...out.map((h) => ({ ...check(`${h.isin}: units × price = value (rounding)`, 1, closeEnough(h.units, h.price, h.value) ? 1 : 0, "count"), tolerance: PRECISION })),
  ];
  if (endValue !== undefined) checks.push(totalCheck("Total = performance end value", endValue, listTotal ?? -1, "money"));
  return evidence("dep_holdings", checks, { date, holdings: out });
}

export const parser: Parser = {
  id: "postfinance.dep",
  kind: "dep",
  institution: "PostFinance",
  country: "CH",
  docType: "evidence",
  detect: detector(
    (name) => name.startsWith("DEP_"),
    (page1) => page1.some((l) => /^(Transaktionsabrechnung|Ausschüttung|Gebührenbelastung|Depotauszug|E-Steuerauszug)/.test(l)),
  ),
  parse: (doc) => parseDep(doc.pdf!),
};
