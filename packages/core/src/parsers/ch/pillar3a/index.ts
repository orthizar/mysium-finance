import { wordLines, type PdfText, type Word } from "../../../pdf";
import { box, check, evidence, rappen, sum, text, total, type ParsedEvidence } from "../../common";
import type { Detection, DocInput, Parser } from "../../contract";

/**
 * Pillar 3a contribution certificate: the federal form 21 EDP ("Bescheinigung über
 * Vorsorgebeiträge", Art. 8 BVV 3) that insurers and bank foundations fill in. The money
 * left the account as ordinary bookings, so this is evidence, never bookings.
 * Gated by the form's own total: the contribution lines = "Total Beiträge an die Säule 3a".
 * No total, or one that cannot be read, goes to review.
 */

/** Spaces removed: the text layer of a scan often spaces out every letter and digit. */
const compact = (ws: Word[]) => text(ws).replace(/\s/g, "");

const TITLE = /BescheinigungüberVorsorgebeiträge|Attestationconcernantlescotisationsdeprévoyance/i;
const TOTAL = /(TotalBeiträge|Totaldescotisations).*3a/i;

/** "7'056.00", "7 056.-" to Rappen. A bare integer is not an amount. */
function amount(ws: Word[]): number | undefined {
  const s = ws.map((w) => w.text).join("").replace(/[\s'’]|^(CHF|Fr\.)/g, "");
  return rappen(s.replace(/\.[-–—]+$/, ".00"));
}

interface Certificate {
  total?: number;
  lines: number[];
  years: string[];
  provider: string;
  totalBox: Word[];
  /** Everything on the page, to tell a copy from another certificate. */
  page: string;
}

/** The index of the last line matching `re`, or -1. */
const lastOf = (ls: Word[][], re: RegExp) => ls.reduce((found, l, i) => (re.test(compact(l)) ? i : found), -1);

/**
 * The words of the figure in the amount column, which starts at `edge`. Thousands may stick out
 * to the left of it: a digit group a word space away belongs to the figure. One further off, but
 * still close, leaves it unclear where the figure starts, so none is read.
 */
function figure(line: Word[], edge: number): Word[] {
  let i = line.findIndex((w) => w.x0 >= edge);
  if (i < 0) return [];
  const end = line.slice(i);
  for (; i > 0; i--) {
    const prev = line[i - 1]!;
    const gap = end[0]!.x0 - prev.x1;
    if (gap >= 30 || !/[\d'’]$/.test(prev.text)) break;
    if (gap >= 8 || !/^[\d\s'’]+$/.test(prev.text)) return [];
    end.unshift(prev);
  }
  return end;
}

function certificates(pdf: PdfText): Certificate[] {
  const all = wordLines(pdf.words);
  return pdf.pages.flatMap((size, i) => {
    const ls = all.filter((l) => l[0]!.page === i + 1);
    const end = ls.findIndex((l) => TOTAL.test(compact(l)));
    // The form has its total line, or at least its title and the columns under it: a cover letter
    // that only names the form is neither.
    const form = ls.some((l) => TITLE.test(compact(l))) && ls.some((l) => /Année|Anno|fondazionebancaria/i.test(compact(l)));
    if (end < 0 && !form) return [];
    // The amounts (and the year above them) stand in the form's right-hand column.
    const edge = size.width * 0.83;
    const right = (l: Word[]) => l.filter((w) => w.x0 >= edge);
    const above = end < 0 ? ls : ls.slice(0, end);
    // The contribution lines start below the last column heading, "Jahr - Année - Anno".
    const head = lastOf(above, /Année|Anno/);
    const rows = head < 0 ? [] : above.slice(head + 1);
    // The year heads that column, under "Jahr - Année - Anno"; a scan may garble the label, not the place.
    const years = above.map((l) => compact(right(l))).filter((s) => /^20\d\d$/.test(s));
    // The institution is named right below the labels of box a, in the left half of the page.
    const label = lastOf(above, /fondazionebancaria/i);
    const provider = label < 0 ? "" : text((above[label + 1] ?? []).filter((w) => w.x0 < size.width * 0.55));
    const totalBox = end < 0 ? [] : figure(ls[end]!, edge);
    return [{ total: amount(totalBox), lines: rows.flatMap((l) => amount(figure(l, edge)) ?? []), years: [...new Set(years)], provider, totalBox, page: ls.map(compact).join("\n") }];
  });
}

export function parsePillar3a(pdf: PdfText): ParsedEvidence {
  const [first, ...others] = certificates(pdf);
  const found = first?.total !== undefined;
  const year = first?.years.length === 1 ? first.years[0]! : "";
  const checks = [
    check("certificate total found", 1, found ? 1 : 0, "count"),
    check("contribution year found", 1, year ? 1 : 0, "count"),
    ...(found
      ? [
          check("total is more than zero", 1, first.total! > 0 ? 1 : 0, "count"),
          total("contribution lines = certificate total", first.total!, sum(first.lines), "money"),
        ]
      : []),
    // A second page with the form must be a copy: two different certificates are ambiguous.
    ...others.map((o, i) =>
      check(`certificate ${i + 2} is a copy of the first`, 1, o.page === first!.page ? 1 : 0, "count"),
    ),
  ];
  return evidence("pillar_3a_certificate", checks, {
    date: year ? `${year}-12-31` : undefined,
    fields: { year: year ? Number(year) : "", provider: first?.provider ?? "", contributions: first?.total ?? 0 },
    boxes: found ? [{ label: "contributions", box: box(first.totalBox) }] : [],
  });
}

/**
 * The form usually sits behind the provider's cover letter and the file name says nothing, so
 * every page is searched, and the form's title with its total line is enough on its own.
 */
function detect({ name, pdf }: DocInput): Detection | null {
  // "3a" alone is also a year's suffix or a house number: it takes "Säule" or "Vorsorge" with it.
  const file = name.replace(/^.*\//, "").normalize("NFC");
  const named = /^pillar3a|vorsorgebescheinigung|^(?=.*bescheinigung).*(vorsorge|(säule|saeule|pilier|pilastro)[ _-]*3a(?![a-z\d]))/i.test(file);
  const lines = pdf ? wordLines(pdf.words).map(compact) : [];
  if (lines.some((l) => TITLE.test(l)) && lines.some((l) => TOTAL.test(l))) return { confidence: 0.9, reason: "form 21 title and 3a total" };
  return named ? { confidence: 0.6, reason: "file name" } : null;
}

export const parser: Parser = {
  id: "ch.pillar3a",
  kind: "pillar3a",
  institution: "Pillar 3a provider (form 21 EDP)",
  country: "CH",
  docType: "tax",
  detect,
  parse: (doc) => parsePillar3a(doc.pdf!),
};
