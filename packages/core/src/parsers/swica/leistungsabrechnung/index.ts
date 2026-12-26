import type { PdfText, Word } from "../../../pdf";
import { emptyClaim, benefit, linesOf, type Claim } from "../../benefit";
import { amounts, check, isoDate, sum, total, type Check, type ParsedEvidence } from "../../common";
import type { Parser } from "../../contract";

/**
 * A summary table: per invoice the amount, your share, the insurer's share and the balance, with a
 * breakdown by product below it. Gated by the person totals, the grand total and the balance. Only
 * the reimbursement to the insured ("zu Ihren Gunsten") is known; anything else goes to review.
 */

const HEADINGS = /\bRechnungsbetrag Ihr Anteil Anteil .*Saldo$/;
/** Breakdown lines that are your share; every other one is a product the insurer pays from. */
export const COST_SHARE = /^(Franchise|Selbstbehalt|Spitalbeitrag|Nicht versichert)\b/;

interface Row {
  billed: number;
  yours: number;
  insurer: number;
  balance: number;
}

const COLUMNS = ["billed", "yours", "insurer", "balance"] as const;

export function parseStatement(pdf: PdfText): ParsedEvidence {
  const claims: (Row & { dates: string[]; parts: { label: string; amount: number }[] })[] = [];
  const persons: { row: Row; from: number; to: number }[] = [];
  let grand: (Row & { side: string; words: Word[] }) | undefined;
  let balance: number | undefined;
  let owedToYou = false;
  let headings = false;
  let open = false;

  for (const { words, text } of linesOf(pdf)) {
    const figures = amounts(words).map((a) => a.r);
    const [billed, yours, insurer, bal] = figures;
    const row = figures.length === 4 ? { billed: billed!, yours: yours!, insurer: insurer!, balance: bal! } : undefined;
    const side = /^Total zu (Ihren|unseren) Gunsten\b/.exec(text)?.[1];
    if (HEADINGS.test(text)) headings = true;
    else if (side && row) (grand = { ...row, side, words }), (open = false);
    else if (/^Saldo zu (Ihren|unseren) Gunsten\b/.test(text)) (balance = figures.at(-1)), (owedToYou = text.startsWith("Saldo zu Ihren"));
    else if (/^Total\b/.test(text) && row) {
      persons.push({ row, from: persons.at(-1)?.to ?? 0, to: claims.length });
      open = false;
    } else if (row) {
      claims.push({ ...row, dates: words.flatMap((w) => isoDate(w.text) ?? []), parts: [] });
      open = true;
    } else if (open && figures.length === 1 && /\bCHF\b/.test(text)) claims.at(-1)!.parts.push({ label: text, amount: figures[0]! });
  }

  const columns = (name: string, printed: Row, of: Row[]) => COLUMNS.map((c) => total(`${name} (${c})`, printed[c], sum(of.map((r) => r[c])), "money"));
  const of = (parts: { label: string; amount: number }[], re: RegExp) => sum(parts.filter((p) => re.test(p.label)).map((p) => p.amount));
  const checks: Check[] = [
    check("column headings found", 1, headings ? 1 : 0, "count"),
    check("claims and totals found", 1, claims.length && persons.length && grand && balance !== undefined ? 1 : 0, "count"),
    check("reimbursement to you", 1, grand?.side === "Ihren" && owedToYou ? 1 : 0, "count"),
  ];
  const read: Claim[] = claims.map((c, i) => {
    const name = `claim ${i + 1}`;
    const costShare = of(c.parts, COST_SHARE);
    checks.push(
      check(`${name}: invoice = your share + insurer`, c.billed, c.yours + c.insurer, "money"),
      check(`${name}: balance = insurer share`, c.insurer, c.balance, "money"),
      check(`${name}: cost share lines = your share`, c.yours, costShare, "money"),
      check(`${name}: product lines = insurer share`, c.insurer, sum(c.parts.map((p) => p.amount)) - costShare, "money"),
    );
    return {
      ...emptyClaim(),
      billed: c.billed,
      insurer: c.insurer,
      patient: c.yours,
      franchise: of(c.parts, /^Franchise\b/),
      coPay: of(c.parts, /^Selbstbehalt\b/),
      notCovered: of(c.parts, /^Nicht versichert\b/),
      side: "Ihren",
      dates: c.dates,
    };
  });
  const empty = { billed: 0, yours: 0, insurer: 0, balance: 0 };
  persons.forEach((p, i) => checks.push(...columns(`person ${i + 1}: claims = Total`, p.row, claims.slice(p.from, p.to))));
  checks.push(
    check("every claim is in a person's total", claims.length, persons.at(-1)?.to ?? 0, "count"),
    ...columns("claims = Total zu Ihren Gunsten", grand ?? empty, claims),
    total("balance = insurer total", balance ?? 0, grand?.insurer ?? 0, "money"),
  );

  return benefit(read, checks, { paidToYou: grand?.side === "Ihren" ? (balance ?? 0) : 0, youOwe: 0, totals: grand?.words });
}

export const parser: Parser = {
  id: "swica.leistungsabrechnung",
  kind: "swica",
  institution: "SWICA",
  country: "CH",
  docType: "insurance",
  // By content only: the file name is whatever the portal or the scanner chose.
  detect: ({ pdf }) => {
    if (!pdf) return null;
    const ls = linesOf(pdf).map((l) => l.text);
    return ls.some((l) => /^LEISTUNGSABRECHNUNG\b/.test(l)) && ls.some((l) => HEADINGS.test(l)) ? { confidence: 0.9, reason: "title and column headings" } : null;
  },
  parse: (doc) => parseStatement(doc.pdf!),
};
