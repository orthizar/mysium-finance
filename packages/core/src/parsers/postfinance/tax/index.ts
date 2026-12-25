import { wordLines, type PdfText } from "../../../pdf";
import { box, check, evidence, isoDate, joinThousands, rappen, text, total, type Check, type ParsedEvidence } from "../../common";
import { detector, type Parser } from "../../contract";
import { cells, header } from "../interest-table";

/**
 * Year-end interest and fee closing for an account (`TAX_*`). The net interest
 * is also booked in the monthly statement (ZINSABSCHLUSS), so this is evidence.
 */
export function parseTax(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const { i, cols, firstX } = header(ls);
  const rows = ls.slice(i + 1).map((l) => ({ l, ...cells(l, cols, firstX) }));
  const before = rows.find((r) => /Kontostand$/.test(r.label));
  const after = rows.find((r) => /Kontostand nach Zinsabschluss/.test(r.label));
  const brutto = rows.find((r) => /^Bruttozins/.test(r.label));
  const zins = rows.find((r) => /^Zins$/.test(r.label));
  const vst = rows.find((r) => /^Verrechnungssteuer/.test(r.label));
  const netto = rows.find((r) => /^Nettozins/.test(r.label));
  const feeTotal = ls.map((l) => joinThousands(l)).find((l) => /^Total Gebühren/.test(text(l)));
  const fees = feeTotal ? rappen(feeTotal.at(-1)!.text) ?? 0 : 0;
  const net = netto?.credit ?? 0;
  const date = isoDate(/(\d{2}\.\d{2}\.\d{4})/.exec(before?.label ?? "")?.[1] ?? "");
  const checks: Check[] = [
    check("balances found", 1, before?.saldo !== undefined && after?.saldo !== undefined ? 1 : 0, "count"),
    total("balance before + net interest = balance after", after?.saldo ?? -1, (before?.saldo ?? 0) + net, "money"),
    total("gross credit − gross debit = interest", zins?.credit ?? 0, (brutto?.credit ?? 0) - (brutto?.debit ?? 0), "money"),
    total("interest − withholding tax = net interest", net, (zins?.credit ?? 0) - (vst?.debit ?? 0), "money"),
  ];
  // Only the first closing is read: a second one would be dropped unseen.
  const closings = rows.filter((r) => /Kontostand nach Zinsabschluss/.test(r.label)).length;
  if (closings > 1) checks.push(check("one closing per file", 1, closings, "count"));
  const iban =/IBAN\s*(CH[\d ]+)/.exec(ls.map(text).find((t) => /^IBAN/.test(t)) ?? "")?.[1]?.replace(/\s/g, "");
  return evidence("tax_interest", checks, {
    date,
    account: iban,
    fields: {
      grossInterest: brutto?.credit ?? 0,
      debitInterest: brutto?.debit ?? 0,
      withholdingTax: vst?.debit ?? 0,
      netInterest: net,
      fees,
      balance: after?.saldo ?? 0,
    },
    boxes: [netto, after].filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({ label: r.label, box: box(r.l) })),
  });
}

export const parser: Parser = {
  id: "postfinance.tax",
  kind: "tax",
  institution: "PostFinance",
  country: "CH",
  docType: "tax",
  detect: detector(
    (name) => name.startsWith("TAX_"),
    (page1) => page1.some((l) => /^Bruttozins/.test(l)) && page1.some((l) => /^Nettozins/.test(l)),
  ),
  parse: (doc) => parseTax(doc.pdf!),
};
