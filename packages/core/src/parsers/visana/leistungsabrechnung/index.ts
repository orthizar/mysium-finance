import type { PdfText, Word } from "../../../pdf";
import { emptyClaim, benefit, linesOf, type Claim, type Progress, type Side } from "../../benefit";
import { amounts, check, isoDate, sum, total, type Check, type ParsedEvidence } from "../../common";
import type { Parser } from "../../contract";

/**
 * One block per claim ("Belegnummer") with a column table, a summary of the payments and an overview
 * of the year's cost share. Gated by each claim's totals, its own arithmetic and the summary.
 */

const COLUMNS = ["billed", "franchise", "coPay", "notCovered", "insurer", "patient"] as const;
type Column = (typeof COLUMNS)[number];
type Row = Record<Column, number>;

const HEADINGS = /^Betrag Franchise Selbst- .*Unsere .*Anteil$/;

/** The right edges of the six columns, from the heading line. Also used by the anonymiser. */
export function columnEdges(words: { text: string; x1: number }[]): number[] | undefined {
  const at = (re: RegExp) => words.findIndex((w) => re.test(w.text));
  const unsere = at(/^Unsere/);
  const found = [at(/^Betrag/), at(/^Franchise/), at(/^Selbst-/), unsere - 1, unsere, words.length - 1].map((i) => words[i]?.x1);
  return unsere > 0 && found.every((x) => x !== undefined) ? (found as number[]) : undefined;
}

export const isColumnHeading = (line: string) => HEADINGS.test(line);

const zeroRow = (): Row => ({ billed: 0, franchise: 0, coPay: 0, notCovered: 0, insurer: 0, patient: 0 });

interface Block {
  edges?: number[];
  invoice?: number;
  items: Row[];
  totals?: Row;
  /** Which columns the totals line prints: it leaves out the cost-share ones that are empty. */
  printed?: Set<Column>;
  totalWords?: Word[];
  pay?: { side: Side; amount: number };
  dates: string[];
  stray: number;
}

export function parseStatement(pdf: PdfText): ParsedEvidence {
  const blocks: Block[] = [];
  let block: Block | undefined;
  let summary = false;
  const rows: { ihr: number; unsere: number }[] = [];
  let sumRow: { ihr: number; unsere: number } | undefined;
  let net: { side: Side; amount: number } | undefined;
  let transfer: number | undefined;
  let overview = 0;
  let repeated = false;
  let year: number | undefined;
  const share: Partial<Record<"franchise" | "coPay", { max: number; used: number }>> = {};

  const read = (b: Block, words: Word[], printed?: Set<Column>): Row => {
    const row = zeroRow();
    const taken = new Set<number>();
    for (const a of amounts(words)) {
      const distance = (b.edges ?? []).map((x) => Math.abs(x - a.w.x1));
      const i = distance.indexOf(Math.min(...distance));
      if (i < 0 || distance[i]! > 15 || taken.has(i)) b.stray++;
      else (row[COLUMNS[i]!] = a.r), printed?.add(COLUMNS[i]!);
      taken.add(i);
    }
    return row;
  };

  for (const { words, text } of linesOf(pdf)) {
    const figures = amounts(words).map((a) => a.r);
    const side = /^Zu (Ihren|unseren) Gunsten\b/.exec(text)?.[1] as Side | undefined;
    const title = /^Übersicht Kostenbeteiligung\b\D*(\d{4})?/.exec(text);
    if (title) {
      overview++;
      summary = false;
      year = title[1] ? Number(title[1]) : undefined;
      block = undefined;
    } else if (/^Belegnummer \S+ Leistung Nr\./.test(text)) {
      blocks.push((block = { items: [], dates: [], stray: 0 }));
      summary = false;
    } else if (/^Zu Ihren Gunsten Zu unseren Gunsten$/.test(text)) {
      summary = true;
      block = undefined;
    } else if (summary) {
      if (side && figures.length === 1) net = { side, amount: figures[0]! };
      else if (/^Den Betrag von CHF\b/.test(text)) transfer = figures[0];
      else if (figures.length === 2) {
        const pair = { ihr: figures[0]!, unsere: figures[1]! };
        if (/^Total CHF\b/.test(text)) sumRow = pair;
        else if (!sumRow) rows.push(pair);
      }
    } else if (overview && /^(Franchise|Selbstbehalt) /.test(text) && figures.length === 2) {
      const row = text.startsWith("Franchise") ? "franchise" : "coPay";
      if (share[row]) repeated = true;
      share[row] = { max: figures[0]!, used: figures[1]! };
    } else if (block) {
      if (isColumnHeading(text)) block.edges = columnEdges(words);
      else if (/^Behandlung\b/.test(text)) block.dates = words.flatMap((w) => isoDate(w.text) ?? []);
      else if (/^Total Rechnung\b/.test(text)) block.invoice = figures.at(-1);
      else if (/^Total CHF\b/.test(text)) (block.printed = new Set()), (block.totals = read(block, words, block.printed)), (block.totalWords = words);
      else if (side && figures.length === 1) block.pay = { side, amount: figures[0]! };
      else if (block.invoice !== undefined && !block.totals && figures.length) block.items.push(read(block, words));
    }
  }

  const checks: Check[] = [check("claims found", 1, blocks.length ? 1 : 0, "count")];
  const claims: Claim[] = blocks.map((b, i) => {
    const name = `claim ${i + 1}`;
    // A column the totals line leaves out is added up from the lines.
    const t = Object.fromEntries(COLUMNS.map((c) => [c, b.printed?.has(c) ? b.totals![c] : sum(b.items.map((r) => r[c]))])) as Row;
    const complete = b.edges && b.totals && b.invoice !== undefined && b.pay && b.items.length;
    const share = t.franchise + t.coPay + t.notCovered;
    checks.push(
      check(`${name}: columns, lines and totals found`, 1, complete ? 1 : 0, "count"),
      check(`${name}: every amount sits in a column`, 0, b.stray, "count"),
      total(`${name}: invoice total = Total CHF`, b.invoice ?? 0, t.billed, "money"),
      check(`${name}: totals of amount, insurer and your share printed`, 3, (["billed", "insurer", "patient"] as const).filter((c) => b.printed?.has(c)).length, "count"),
      ...COLUMNS.filter((c) => b.printed?.has(c)).map((c) => total(`${name}: sum of lines = Total CHF (${c})`, t[c], sum(b.items.map((r) => r[c])), "money")),
      check(`${name}: invoice = cost share + insurer`, t.billed, share + t.insurer, "money"),
      check(`${name}: your share = franchise + co-pay + not covered`, t.patient, share, "money"),
      total(`${name}: payment matches the table`, b.pay?.amount ?? 0, b.pay?.side === "unseren" ? t.patient : t.insurer, "money"),
    );
    return { ...emptyClaim(), billed: t.billed, insurer: t.insurer, patient: t.patient, franchise: t.franchise, coPay: t.coPay, notCovered: t.notCovered, side: b.pay?.side, dates: b.dates };
  });

  const paid = (side: Side) => sum(blocks.map((b) => (b.pay?.side === side ? b.pay.amount : 0)));
  const difference = (sumRow?.ihr ?? 0) - (sumRow?.unsere ?? 0);
  checks.push(
    check("summary found", 1, sumRow && net ? 1 : 0, "count"),
    check("summary lists every claim", blocks.length, rows.length, "count"),
    total("summary rows = Total (to you)", sumRow?.ihr ?? 0, sum(rows.map((r) => r.ihr)), "money"),
    total("summary rows = Total (to the insurer)", sumRow?.unsere ?? 0, sum(rows.map((r) => r.unsere)), "money"),
    total("claims = summary (to you)", sumRow?.ihr ?? 0, paid("Ihren"), "money"),
    total("claims = summary (to the insurer)", sumRow?.unsere ?? 0, paid("unseren"), "money"),
    total("net payment = difference of the totals", net?.amount ?? 0, net?.side === "unseren" ? -difference : difference, "money"),
    ...(transfer === undefined ? [] : [total("transfer = net payment", net?.amount ?? 0, transfer, "money")]),
  );

  // Several overviews, or a row twice in one, would be several insured persons: no single progress then.
  let progress: Progress | undefined;
  if (overview === 1 && !repeated) {
    const { franchise, coPay } = share;
    checks.push(check("cost share overview read", 1, franchise && coPay ? 1 : 0, "count"));
    if (franchise && coPay) {
      checks.push(check("cost share used is within its maximum", 0, [franchise, coPay].filter((s) => s.used > s.max).length, "count"));
      progress = { year, franchiseMax: franchise.max, franchiseUsed: franchise.used, coPayMax: coPay.max, coPayUsed: coPay.used };
    }
  }

  return benefit(claims, checks, {
    paidToYou: net?.side === "Ihren" ? net.amount : 0,
    youOwe: net?.side === "unseren" ? net.amount : 0,
    progress,
    totals: blocks[0]?.totalWords,
  });
}

export const parser: Parser = {
  id: "visana.leistungsabrechnung",
  kind: "visana",
  institution: "Visana",
  country: "CH",
  docType: "insurance",
  // By content only: the file name is whatever the portal or the scanner chose.
  detect: ({ pdf }) => {
    if (!pdf) return null;
    const ls = linesOf(pdf).map((l) => l.text);
    return ls.includes("Leistungsabrechnung") && ls.some(isColumnHeading) ? { confidence: 0.9, reason: "title and column headings" } : null;
  },
  parse: (doc) => parseStatement(doc.pdf!),
};
