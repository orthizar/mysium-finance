/**
 * What every health insurer's benefit statement (Leistungsabrechnung) is read into. Evidence only:
 * the money it moves is a booking on an account statement. Nothing that names a person, a provider or
 * a treatment is kept, only figures and dates.
 */
import { wordLines, type PdfText, type Word } from "../pdf";
import { box, evidence, sum, text, type Box, type Check, type ParsedEvidence } from "./common";

/** Who the insurer paid: the insured (tiers garant) or the provider, billing the insured (tiers payant). */
export type Side = "Ihren" | "unseren";

export interface Claim {
  billed: number;
  insurer: number;
  patient: number;
  franchise: number;
  coPay: number;
  notCovered: number;
  side?: Side;
  /** ISO dates of the treatment. */
  dates: string[];
}

/** The cost share of the year so far, as the statement prints it. */
export interface Progress {
  year?: number;
  franchiseMax: number;
  franchiseUsed: number;
  coPayMax: number;
  coPayUsed: number;
}

export const emptyClaim = (): Claim => ({ billed: 0, insurer: 0, patient: 0, franchise: 0, coPay: 0, notCovered: 0, dates: [] });

export const linesOf = (pdf: PdfText) => wordLines(pdf.words).map((words) => ({ words, text: text(words) }));

export function benefit(claims: Claim[], checks: Check[], rest: { paidToYou: number; youOwe: number; progress?: Progress; totals?: Word[] }): ParsedEvidence {
  const total = (k: "billed" | "insurer" | "patient" | "franchise" | "coPay" | "notCovered") => sum(claims.map((c) => c[k]));
  const sides = new Set(claims.map((c) => c.side));
  const dates = claims.flatMap((c) => c.dates).sort();
  const boxes: { label: string; box: Box }[] = rest.totals ? [{ label: "billed", box: box(rest.totals) }] : [];
  return evidence("benefit_statement", checks, {
    date: dates.at(-1),
    fields: {
      tiers: sides.size > 1 ? "mixed" : sides.has("Ihren") ? "garant" : sides.has("unseren") ? "payant" : "",
      claims: claims.length,
      treatmentFrom: dates[0] ?? "",
      treatmentTo: dates.at(-1) ?? "",
      billed: total("billed"),
      insurerShare: total("insurer"),
      patientShare: total("patient"),
      franchise: total("franchise"),
      coPay: total("coPay"),
      notCovered: total("notCovered"),
      paidToYou: rest.paidToYou,
      youOwe: rest.youOwe,
      ...(rest.progress && {
        costShareYear: rest.progress.year ?? "",
        franchiseUsed: rest.progress.franchiseUsed,
        franchiseMax: rest.progress.franchiseMax,
        coPayUsed: rest.progress.coPayUsed,
        coPayMax: rest.progress.coPayMax,
      }),
    },
    boxes,
  });
}
