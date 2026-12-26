import { wordLines, type PdfText, type Word } from "../../../pdf";
import { box, check, evidence, isoDate, rappen, sum, text, total, type ParsedEvidence } from "../../common";
import { detector, type Parser } from "../../contract";

/**
 * Swiss salary certificate (Lohnausweis, form 11). It summarises a year of
 * salary already paid into the account, so it is evidence, never bookings.
 * Gated by its own totals: Ziffer 8 (gross) = 1 + 2 + 3 + … + 7, and
 * Ziffer 11 (net) = 8 − 9 − 10.1 − 10.2. A mismatch goes to review.
 *
 * Layouts differ between issuers and some are OCR scans, so rows are keyed by
 * the Ziffer heading at the start of a line and figures are read from the
 * right-hand column only, as whole francs or with Rappen.
 */

/** "4000", "4 0 0 0" (whole francs) or "4'000.50" to Rappen. Keeps the sign. */
function amount(s: string): number | undefined {
  const t = s.replace(/[\s'’]/g, "");
  if (!/\d/.test(t)) return undefined;
  if (/^-?\d+\.\d{2}$/.test(t)) return rappen(t);
  if (/^-?\d+$/.test(t)) return Number(t) * 100;
  return undefined;
}

/** Deductions (9, 10.x) are printed with or without a minus: read as positive. */
const isDeduction = (key: string) => key === "9" || key.startsWith("10");

const HEAD = /^(\d(?:\s?\d)?)\s*[.,]?(?:\s|[^\d\s.,]|$)/;
const SUB = /(?<![\d.])(2\.[123]|10\.[12])(?![\d.])/g;
/** Ziffern with exactly one figure; 1 to 7 are sums of their lines. */
const SINGLE = new Set(["8", "9", "10.1", "10.2", "11", "12"]);
/** The form's heading of Ziffer 1, spaces removed. */
const SALARY = /^1?[.,]?(?:Lohn(?!art)|Salaire|Salario)/;
/** The form's printed labels (de, fr, it), spaces removed, by Ziffer. */
const LABELS: [number, RegExp][] = [
  [2, /Nebenleistung|accessoir|accessori/i],
  [3, /Unregelm|nonpériodique|aperiodich/i],
  [4, /Kapitalleist|encapital|incapitale/i],
  [5, /Beteiligungs|participation|partecipazion/i],
  [6, /Verwaltungsrat|d.administration|amministrazione/i],
  [7, /AndereLeist|Autresprestations|Altreprestazioni/i],
  [8, /Bruttolohn|Salairebrut|Salariolordo/i],
  [9, /AHV\/IV|AVS\/AI/i],
  [10, /BeruflicheVorsorge|Prévoyance|Previdenz/i],
  [11, /Nettolohn|Salairenet|Salarionetto/i],
  [12, /Quellensteuer|àlasource|allafonte/i],
];
const SALARY_LABEL = /Lohn|Salaire|Salario/i;
/** A second line of a row is at most this far (points) under the line with its Ziffer. */
const WRAP = 12;
const DATES =/(\d{2})\.?(\d{2})\.?(20\d{2})/g;

/** The two dates of the period, from the year row on `page`, else from a "… bis …" line. */
function periodOf(ls: Word[][], page: number): string[] {
  // Year row "E 01.01.2025 31.12.2025": maybe letter-spaced or missing a dot.
  let dates: string[] = [];
  for (const l of ls) {
    if (l[0]!.page !== page || l[0]!.y1 > 130) continue;
    const t = text(l).replace(/\s/g, "");
    const i = t.search(/E\d{2}\.?\d{2}/);
    if (i >= 0) dates = [...t.slice(i + 1).matchAll(DATES)].slice(0, 2).map((m) => `${m[1]}.${m[2]}.${m[3]}`);
    if (dates.length === 2) return dates;
  }
  const m = /(\d{2}\.\d{2}\.\d{4})\s*(?:bis|-|–)\s*(\d{2}\.\d{2}\.\d{4})/.exec(
    ls.map(text).find((s) => /\d{2}\.\d{2}\.\d{4}\s*(bis|-|–)/.test(s)) ?? "",
  );
  return m ? [m[1]!, m[2]!] : [];
}

export function parseLohnausweis(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const pages = [...new Set(pdf.words.map((w) => w.page))].sort((a, b) => a - b);
  const page = pages[0]!;
  const width = pdf.pages[0]?.width ?? 595;
  type Z = Record<string, { v: number; n: number; l: Word[] }>;
  type Figure = { key: string; val: number; words: Word[] };
  const fresh = () => ({
    z: {} as Z, head: 0, key: "", negs: new Set<string>(), order: 0, pages: [] as number[], salary: false,
    /** The last line with the current Ziffer. */
    at: undefined as Word | undefined,
    /** Figures away from their row, held until the next Ziffer shows whether one was skipped. */
    held: [] as Figure[],
    lost: 0,
  });
  const count = (c: ReturnType<typeof fresh>, { key, val, words }: Figure) => {
    if (val < 0) c.negs.add(key);
    // A bare heading figure is held apart: it is a subtotal if sub-lines exist.
    const k = key === "10" ? "10.h" : key === "2" ? "2.h" : key;
    const e = c.z[k];
    if (e) {
      e.v += val;
      e.n++;
      e.l.push(...words);
    } else c.z[k] = { v: val, n: 1, l: words };
  };
  const settle = (c: ReturnType<typeof fresh>) => c.held.splice(0).forEach((f) => count(c, f));
  let st = fresh();
  const certs: (typeof st)[] = [];
  for (const pg of pages) {
    const { z } = st;
    st.pages.push(pg);
    for (const l of ls) {
      if (l[0]!.page !== pg) continue;
      const left = l.filter((w) => w.x0 < width * 0.8);
      // Words left of the printed form are scan noise (punch holes, edges), never a heading.
      const start = text(left.filter((w) => w.x0 >= width * 0.06 && w.x0 < 110));
      const sub = /^(2\.[123]|10\.[12])(?:\s|$)/.exec(start)?.[1];
      const lead = sub ? ([, sub.split(".")[0]] as string[]) : HEAD.exec(start);
      const n = lead ? Number(lead[1]!.replace(/\s/g, "")) : 0;
      // A heading that goes backwards means an earlier line was mistaken for one
      // (a stray "2 Hauptstrasse" before Ziffer 1): ambiguous, so the gate fails.
      // Past Ziffer 12 only a numbered footer is harmless: heading 12, or a line with a
      // figure, would be skipped silently there, so it still counts.
      const right = l.filter((w) => w.x0 >= width * 0.8 && /^[\d\s'’.,-]+$/.test(w.text));
      if (n >= 1 && n <= 12 && n < st.head && (st.head <= 12 || n === 12 || right.length)) st.order++;
      let headed = false;
      if (n >= 1 && n <= 15 && n >= st.head && (st.head > 0 || n <= 2)) {
        // A Ziffer is missing before this one: held figures may belong to its row.
        if (n > st.head + 1) st.lost += st.held.splice(0).length;
        else if (n > st.head) settle(st);
        headed = true;
        st.head = n;
        st.key = String(n);
      }
      if (st.head === 2 || st.head === 10) {
        const subs = [...text(left).matchAll(SUB)].map((m) => m[1]!).filter((k) => k.startsWith(`${st.head}.`));
        if (subs.length) [st.key, headed] = [subs.at(-1)!, true];
      }
      if (headed) st.at = l[0];
      if (!st.key || st.head > 12) continue;
      if (st.key === "1" && SALARY.test(text(left).replace(/\s/g, ""))) st.salary = true;
      let val = right.length ? amount(text(right)) : undefined;
      if (val === undefined) continue;
      if (isDeduction(st.key)) val = Math.abs(val);
      const figure = { key: st.key, val, words: right };
      if (headed) count(st, figure);
      else {
        // No Ziffer read on this line: a second line of the current row, or a row whose Ziffer was lost.
        const label = text(left).replace(/\s/g, "");
        const near = st.at?.page === pg && l[0]!.y1 - st.at.y1 <= WRAP;
        const own = st.head === 1 ? SALARY_LABEL.test(label) : LABELS.some(([z, re]) => z === st.head && re.test(label));
        if (!own && LABELS.some(([z, re]) => z !== st.head && re.test(label))) st.lost++;
        else if (own || near) count(st, figure);
        else st.held.push(figure);
      }
    }
    // A page that completes Ziffer 8 and 11 ends a certificate; later pages may hold another.
    const has = (k: string) => z[k] || st.held.some((f) => f.key === k);
    if (has("8") && has("11")) {
      settle(st);
      certs.push(st);
      st = fresh();
    }
  }
  settle(st);
  if (!certs.length) certs.push(st);
  const { z, negs } = certs[0]!;
  // A bare heading figure (2 or 10) is the only figure only when no sub-lines exist;
  // otherwise it is a subtotal that must agree with them.
  const headingChecks = [];
  for (const [h, subs] of [["2.h", ["2.1", "2.2", "2.3"]], ["10.h", ["10.1", "10.2"]]] as const) {
    const hv = z[h];
    if (!hv) continue;
    const present = subs.filter((k) => z[k]);
    if (!present.length) z[subs[0]] = hv;
    else headingChecks.push(check(`Ziffer ${h.split(".")[0]} subtotal = its lines`, hv.v, sum(present.map((k) => z[k]!.v)), "money"));
  }
  // A single-figure Ziffer with several figures is ambiguous: treat as not found.
  const found = (k: string) => (z[k] && (!SINGLE.has(k) || z[k]!.n === 1) ? 1 : 0);
  const v = (k: string) => (found(k) ? z[k]!.v : 0);
  const benefits = sum(["2.1", "2.2", "2.3"].map(v));
  const gross = v("1") + benefits + v("3") + v("4") + v("5") + v("6") + v("7");
  const deductions = v("9") + v("10.1") + v("10.2");
  const checks = [
    check("gross and net found", 1, found("8") && found("11") ? 1 : 0, "count"),
    check("no negative components", 0, negs.size, "count"),
    check("Ziffer headings in order", 0, certs[0]!.order, "count"),
    check("figures only on recognised Ziffer rows", 0, certs[0]!.lost, "count"),
    // Another certificate on later pages must agree; a different one is ambiguous.
    ...certs.slice(1).flatMap((c, i) => [
      check(`certificate ${i + 2} repeats gross (8)`, v("8"), c.z["8"]!.v, "money"),
      check(`certificate ${i + 2} repeats net (11)`, v("11"), c.z["11"]!.v, "money"),
    ]),
    total("Ziffer 1–7 = gross (8)", v("8"), gross, "money"),
    total("gross − deductions (9, 10) = net (11)", v("11"), v("8") - deductions, "money"),
    ...headingChecks,
  ];

  const dates = periodOf(ls, page);
  // Equal totals are not enough to be a copy: another year's certificate may repeat them.
  // Compare the form's header area only: a remarks line further down may hold any date range.
  const headerPeriod = (c: (typeof st)) => periodOf(ls.filter((l) => c.pages.includes(l[0]!.page) && l[0]!.y1 <= 130), c.pages[0]!).join();
  const [first, ...others] = certs.map(headerPeriod);
  if (first && others.some((d) => d && d !== first)) checks.push(check("one period per file", 1, 2, "count"));
  // Pages after the last complete certificate: a different gross or net there is another one.
  // Ziffer 1 counts only under its printed heading: attachments number their lines too.
  const cut = certs[0] !== st && ["1", "8", "11"].some((k) => (k !== "1" || st.salary) && st.z[k] && st.z[k]!.v !== v(k));
  if (cut) checks.push(check("no incomplete second certificate", 1, 0, "count"));
  const start = isoDate(dates[0] ?? "");
  const end = isoDate(dates[1] ?? "");
  checks.push(check("period found", 1, start && end && start <= end && start.slice(0, 4) === end.slice(0, 4) ? 1 : 0, "count"));
  return evidence("salary_certificate", checks, {
    date: end,
    fields: {
      periodStart: start ?? "",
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
      // Not gated by any total, and the row is printed also without tax: unread is unset, not 0.
      ...(found("12") && { withholdingTax: v("12") }),
    },
    boxes: ["8", "11"].filter((k) => found(k)).map((k) => ({ label: k === "8" ? "gross" : "net", box: box(z[k]!.l) })),
  });
}

export const parser: Parser = {
  id: "ch.lohnausweis",
  kind: "lohnausweis",
  institution: "Employer (form 11)",
  country: "CH",
  docType: "salary",
  detect: detector(
    // Guides and other "Lohn…" files are not certificates.
    (name) => /lohnausweis/i.test(name) && !/wegleitung|merkblatt|anleitung/i.test(name),
    (page1) => !page1.some((l) => /Wegleitung|Merkblatt|Anleitung/i.test(l)) && page1.some((l) => /Lohnausweis|Certificat de salaire/.test(l)),
  ),
  parse: (doc) => parseLohnausweis(doc.pdf!),
};
