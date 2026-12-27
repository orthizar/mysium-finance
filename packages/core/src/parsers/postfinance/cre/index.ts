import { wordLines, type PdfText } from "../../../pdf";
import { amounts, box, check, evidence, isoDate, sum, text, total as totalCheck, type ParsedEvidence } from "../../common";
import { detector, type Parser } from "../../contract";

/**
 * E-Finance payment confirmation (`CRE_*`, "Zahlungsbestätigung"). The debit
 * is in the monthly statement; this adds the recipient, so it is evidence.
 * Each payment row starts with its currency; recipient lines follow it.
 */
export function parseCre(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const t = ls.map(text);
  const date = isoDate(/Datum:\s*(\d{2}\.\d{2}\.\d{4})/.exec(t.find((s) => /Datum:/.test(s)) ?? "")?.[1] ?? "");
  const start = t.findIndex((s) => /^Empfänger/.test(s));
  const end = t.findIndex((s, i) => i > start && /^Total\b/.test(s));
  const payments: { currency: string; amount: number; recipient: string[]; box: ReturnType<typeof box> }[] = [];
  for (const l of ls.slice(start + 1, end)) {
    const a = amounts(l);
    if (/^[A-Z]{3}$/.test(l[0]?.text ?? "") && a.length) payments.push({ currency: l[0]!.text, amount: a.at(-1)!.r, recipient: [], box: box(l) });
    else if (payments.length) payments.at(-1)!.recipient.push(text(l));
  }
  const total = amounts(ls[end] ?? []).at(-1)?.r ?? -1;
  const fee = amounts(ls.find((l) => /^Preis\b/.test(text(l))) ?? []).at(-1)?.r ?? 0;
  const checks = [
    check("payments found", 1, payments.length ? 1 : 0, "count"),
    totalCheck("payments = Total", total, sum(payments.map((p) => p.amount)), "money"),
  ];
  // Only the list up to the first Total is read: a second one would be dropped unseen. It is
  // told by its payment rows and their Total, since its header may be merged with other text.
  const rest = end < 0 ? [] : ls.slice(end + 1);
  const again = rest.findIndex((l) => /^[A-Z]{3}$/.test(l[0]?.text ?? "") && amounts(l).length > 0);
  if (again >= 0 && rest.slice(again).some((l) => /^Total\b/.test(text(l)))) checks.push(check("one confirmation per file", 1, 2, "count"));
  return evidence("payment_confirmation", checks, {
    date,
    fields: {
      payments: payments.length,
      total,
      currency: payments[0]?.currency ?? "",
      fee,
      recipient: payments[0]?.recipient[0] ?? "",
    },
    boxes: payments.map((p) => ({ label: p.recipient[0] ?? "payment", box: p.box })),
  });
}

export const parser: Parser = {
  id: "postfinance.cre",
  kind: "cre",
  institution: "PostFinance",
  country: "CH",
  docType: "evidence",
  detect: detector(
    (name) => name.startsWith("CRE_"),
    (page1) => page1.some((l) => /Zahlungsbestätigung/.test(l)),
  ),
  parse: (doc) => parseCre(doc.pdf!),
};
