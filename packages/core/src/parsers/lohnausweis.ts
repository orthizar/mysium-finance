import { wordLines, type PdfText } from "../pdf";
import { box, check, evidence, isoDate, joinThousands, rappen, sum, text, type ParsedEvidence } from "./common";

/**
 * Swiss salary certificate (Lohnausweis, form 11). It summarises a year of
 * salary already paid into the account, so it is evidence, never bookings.
 * Gated by its own totals: Ziffer 8 (gross) = 1 + 2 + 3 + … + 7, and
 * Ziffer 11 (net) = 8 − 9 − 10.1 − 10.2. A mismatch goes to review.
 */
export function parseLohnausweis(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const z: Record<string, { v: number; l: ReturnType<typeof joinThousands> }> = {};
  for (const l of ls) {
    const t = text(l);
    const m = /^(\d{1,2}(?:\.\d)?)\.?\s/.exec(t);
    if (!m) continue;
    const last = joinThousands(l).at(-1);
    const r = last ? rappen(last.text) : undefined;
    if (r !== undefined && l.length > 1 && !(m[1]! in z)) z[m[1]!] = { v: Math.abs(r), l };
  }
  const v = (k: string) => z[k]?.v ?? 0;
  const items = ["2.1", "2.2", "2.3"].filter((k) => k in z);
  // Ziffer 2 is a heading over 2.1–2.3, but some issuers print a subtotal.
  const benefits = "2" in z ? v("2") : sum(items.map(v));
  const gross = v("1") + benefits + v("3") + v("4") + v("5") + v("6") + v("7");
  const deductions = v("9") + v("10.1") + v("10.2");
  const checks = [
    check("gross and net found", 1, "8" in z && "11" in z ? 1 : 0),
    check("Ziffer 1–7 = gross (8)", v("8"), gross),
    check("gross − deductions (9, 10) = net (11)", v("11"), v("8") - deductions),
  ];
  if ("2" in z && items.length) checks.push(check("Ziffer 2.1–2.3 = Ziffer 2", v("2"), sum(items.map(v))));
  const t = ls.map(text);
  const period = /(\d{2}\.\d{2}\.\d{4})\s*(?:bis|-|–)\s*(\d{2}\.\d{2}\.\d{4})/.exec(
    t.find((s) => /\d{2}\.\d{2}\.\d{4}\s*(bis|-|–)/.test(s)) ?? "",
  );
  const end = isoDate(period?.[2] ?? "");
  return evidence("salary_certificate", checks, {
    date: end,
    fields: {
      periodStart: isoDate(period?.[1] ?? "") ?? "",
      periodEnd: end ?? "",
      salary: v("1"),
      benefits,
      irregular: v("3"),
      capital: v("4"),
      participations: v("5"),
      boardFees: v("6"),
      other: v("7"),
      gross: v("8"),
      social: v("9"),
      pension: v("10.1"),
      pensionBuyIn: v("10.2"),
      net: v("11"),
      withholdingTax: v("12"),
    },
    boxes: ["8", "11"].filter((k) => k in z).map((k) => ({ label: k === "8" ? "gross" : "net", box: box(z[k]!.l) })),
  });
}
