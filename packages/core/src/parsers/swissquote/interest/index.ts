import type { PdfText, Word } from "../../../pdf";
import { box, check, decimal, evidence, isoDate, rappen, sum, text, total, type Check, type ParsedEvidence } from "../../common";
import type { Parser } from "../../contract";
import { cell, detectBy, iban, lines } from "../common";

const RATE_ROUNDING = "the CHF figure is rounded and the printed rate has five decimals";

/** Right edges of the columns. */
const X = { credit: 162, debit: 228, net: 293, tax: 359, total: 424, rate: 490, chf: 548 };
const DATE = /^\d{2}\.\d{2}\.\d{4}$/;

/**
 * Interest statement, one page per currency. The net interest is credited on the account statement,
 * so this is evidence.
 */
export function parseInterest(pdf: PdfText): ParsedEvidence {
  const checks: Check[] = [];
  const boxes: ParsedEvidence["boxes"] = [];
  let net = 0;
  let tax = 0;
  let balance = 0;
  let date: string | undefined;
  let unread = 0;
  for (let page = 1; page <= pdf.pages.length; page++) {
    const ls = lines(pdf, page);
    const lt = ls.map(text).join("\n");
    const ccy = /Währung\s*:\s*([A-Z]{3})/.exec(lt)?.[1];
    const header = ls.findIndex((l) => /^Datum\b.*Habenzins/.test(text(l)));
    const end = ls.findIndex((l, i) => i > header && l[0]!.text === "Total");
    if (!ccy || header < 0 || end < 0) {
      unread++;
      continue;
    }
    date = isoDate(/bis zum (\d{2}\.\d{2}\.\d{4})/.exec(lt)?.[1] ?? "") ?? date;
    const rows = ls.slice(header + 1, end).filter((l) => DATE.test(l[0]!.text));
    const totals = ls[end]!;
    const amount = (l: Word[], x1: number) => rappen(cell(l, x1) ?? "");
    const foreign = ccy !== "CHF";
    const columns: [string, number][] = [["credit interest", X.credit], ["debit interest", X.debit], ["net interest", X.net], ["withholding tax", X.tax], ["CHF", X.chf]];
    if (foreign) columns.push(["interest after tax", X.total]);
    for (const [name, x1] of columns) {
      const printed = amount(totals, x1);
      const found = rows.map((r) => amount(r, x1)).filter((n): n is number => n !== undefined);
      checks.push(total(`${ccy}: sum of ${name} = Total`, printed ?? -1, printed !== undefined && found.length === rows.length ? sum(found) : -2, "money"));
    }
    const credit = amount(totals, X.credit) ?? 0;
    const debit = amount(totals, X.debit) ?? 0;
    const gross = amount(totals, X.net) ?? 0;
    const withheld = amount(totals, X.tax) ?? 0;
    const after = amount(totals, foreign ? X.total : X.chf) ?? 0;
    checks.push(total(`${ccy}: credit − debit = net interest`, gross, credit - debit, "money"), total(`${ccy}: net interest − withholding tax = total`, after, gross - withheld, "money"));
    let rate = 1;
    if (foreign) {
      for (const r of rows) {
        const own = amount(r, X.total);
        const k = decimal(cell(r, X.rate) ?? "");
        const converted = amount(r, X.chf);
        const actual = own !== undefined && k !== undefined ? Math.round(own * k) : -1;
        rate = k ?? rate;
        checks.push({ name: `${ccy}: total × rate = CHF`, expected: converted ?? 0, actual, unit: "money", ok: converted !== undefined && Math.abs(converted - actual) <= 1, tolerance: { rappen: 1, reason: RATE_ROUNDING } });
      }
    } else balance = rappen(ls.find((l) => l[0]!.text === "Kontostand")?.at(-1)?.text ?? "") ?? 0;
    net += amount(totals, X.chf) ?? 0;
    tax += Math.round(withheld * rate);
    boxes.push({ label: "netInterest", box: box(totals) });
  }
  checks.push(check("pages not read", 0, unread, "count"));
  return evidence("sq_interest", checks, {
    date,
    account: iban(lines(pdf).map(text)),
    fields: { netInterest: net, taxWithheld: tax, balance },
    boxes,
  });
}

export const parser: Parser = {
  id: "swissquote.interest",
  kind: "sq_interest",
  institution: "Swissquote",
  country: "CH",
  docType: "tax",
  detect: detectBy(/^(IN_AVI\b|Interest.{1,3}Notice)/i, /^Zinsabrechnung vom /),
  parse: (doc) => parseInterest(doc.pdf!),
};
