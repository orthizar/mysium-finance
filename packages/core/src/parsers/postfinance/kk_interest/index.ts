import { wordLines, type PdfText } from "../../../pdf";
import { box, check, decimal, evidence, isoDate, text, type ParsedEvidence } from "../../common";
import { detector, type Parser } from "../../contract";
import { cells, header } from "../interest-table";

/**
 * Card account interest closing (`KK_Zinsabschluss_*`). Any interest charged
 * appears on the card bill, so this is evidence: the rate and the amount.
 */
export function parseKkInterest(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const { i, cols, firstX } = header(ls);
  const rows = ls.slice(i + 1).map((l) => ({ l, ...cells(l, cols, firstX) }));
  const balance = rows.find((r) => /Kontostand/.test(r.label));
  const rateRow = rows.find((r) => /\d+,?\d*%/.test(r.label));
  const rate = decimal(/(\d+(?:,\d+)?)%/.exec(rateRow?.label ?? "")?.[1] ?? "");
  const interest = rateRow?.debit ?? rateRow?.credit;
  const account = /Kartenkonto\s+([\d ]{12,})/.exec(ls.map(text).find((t) => /^Kartenkonto\s+\d/.test(t)) ?? "")?.[1]?.replace(/\s/g, "");
  const checks = [
    check("balance found", 1, balance?.saldo !== undefined ? 1 : 0, "count"),
    check("interest line found", 1, interest !== undefined && rate !== undefined ? 1 : 0, "count"),
  ];
  return evidence("kk_interest", checks, {
    date: isoDate(/(\d{2}\.\d{2}\.\d{4})/.exec(balance?.label ?? "")?.[1] ?? ""),
    account,
    fields: { rate: rate ?? 0, interest: interest ?? 0, balance: balance?.saldo ?? 0 },
    boxes: rateRow ? [{ label: "interest", box: box(rateRow.l) }] : [],
  });
}

export const parser: Parser = {
  id: "postfinance.kk_interest",
  kind: "kk_interest",
  institution: "PostFinance",
  country: "CH",
  docType: "evidence",
  detect: detector(
    (name) => name.startsWith("KK_Zinsabschluss"),
    (page1) => page1.some((l) => /Zinsabschluss/.test(l)) && page1.some((l) => /^Kartenkonto/.test(l)),
  ),
  parse: (doc) => parseKkInterest(doc.pdf!),
};
