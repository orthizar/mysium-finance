/**
 * Insights from computed aggregates only. Everything here is deterministic and pure:
 * it turns monthly category totals into a small set of facts, and checks that any text
 * written about them (by a model or otherwise) cites no number that is not in those facts.
 * A model only ever sees `Aggregates`, never a booking, a merchant text or a counterparty.
 * Amounts are integer Rappen; percentages are integers computed without floats.
 */
import { CATEGORIES } from "./categories";

export interface MonthCategory {
  /** `YYYY-MM` */
  month: string;
  category: string;
  /** Signed Rappen: expenses negative, income positive. */
  amount: number;
}

export interface Fact {
  id: string;
  /** A fixed English sentence built from the numbers below; safe to show without a model. */
  statement: string;
  /** CHF amounts the statement and any insight about it may cite, already rendered ("1234.50"). Never signed. */
  numbers: string[];
  /** Whole percents it may cite, written with a trailing `%` in text. */
  percents: string[];
  /** Month counts it may cite, written as "3 months" in text. */
  counts: string[];
}

export interface Aggregates {
  month: string;
  /**
   * The up to three calendar months before `month`. The baseline is the mean of those that
   * have any spending, so a month with no bookings is left out rather than counted as zero.
   * (The spending page uses the median of six months; this one is deliberately simpler.)
   */
  baselineMonths: string[];
  facts: Fact[];
}

const kindOf = new Map(CATEGORIES.map((c) => [c.id, c.kind]));
const nameOf = new Map(CATEGORIES.map((c) => [c.id, c.name]));

/** 123450 → "1234.50". Integer arithmetic only. */
export function chf(rappen: number): string {
  const neg = rappen < 0;
  const a = Math.abs(Math.trunc(rappen));
  return `${neg ? "-" : ""}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** Whole-number percent of `part` in `whole`, rounded half up, integers only. */
export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return divRound(part * 100, whole);
}

/** `a / b` rounded half up (toward +infinity on ties), for integer `a` and positive integer `b`, without float division. */
export function divRound(a: number, b: number): number {
  const n = 2 * a + b;
  const d = 2 * b;
  return (n - (((n % d) + d) % d)) / d;
}

const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

function previous(month: string, n: number): string[] {
  let [y, m] = month.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

/**
 * Facts for `month` from monthly category totals. Transfers and savings are left out of
 * spending, as in the spending view. Returns no facts when the month has no expenses.
 */
export function computeAggregates(rows: MonthCategory[], month: string): Aggregates {
  if (!isMonth(month)) throw new Error(`bad month: ${month}`);
  const baselineMonths = previous(month, 3);
  const spend = new Map<string, Map<string, number>>(); // month → top-level category → spent
  const income = new Map<string, number>();
  for (const r of rows) {
    if (!isMonth(r.month)) continue;
    const kind = kindOf.get(r.category);
    if (!kind) continue; // unknown category ids are skipped, as the spending page does
    if (kind === "income") income.set(r.month, (income.get(r.month) ?? 0) + r.amount);
    else if (kind === "expense") {
      const top = r.category.split(".")[0]!;
      const m = spend.get(r.month) ?? new Map<string, number>();
      m.set(top, (m.get(top) ?? 0) - r.amount);
      spend.set(r.month, m);
    }
  }
  const total = (m: string) => [...(spend.get(m)?.values() ?? [])].reduce((a, b) => a + b, 0);
  const facts: Fact[] = [];
  const spent = total(month);
  if (spent <= 0) return { month, baselineMonths, facts };

  // A baseline month counts when it has any expense booking, even if reimbursements or refunds net it
  // to zero or below: it is real data and lowers the mean (decided in #48, pinned by tests).
  const have = baselineMonths.filter((m) => spend.has(m));
  const avg = (f: (m: string) => number) => (have.length ? divRound(have.reduce((a, m) => a + f(m), 0), have.length) : 0);

  facts.push({ id: "spend.total", statement: `Spending in ${month} was CHF ${chf(spent)}.`, numbers: [chf(spent)], percents: [], counts: [] });

  const base = avg(total);
  if (have.length && base > 0) {
    const delta = spent - base;
    const pct = percent(Math.abs(delta), base);
    facts.push({
      id: "spend.vs-baseline",
      statement: `Spending was CHF ${chf(Math.abs(delta))} (${pct}%) ${delta >= 0 ? "above" : "below"} the mean of the previous ${have.length} month(s) with spending, CHF ${chf(base)}.`,
      numbers: [chf(Math.abs(delta)), chf(base)],
      percents: [String(pct)],
      counts: [String(have.length)],
    });
  }

  const current = [...(spend.get(month) ?? [])];
  // Shares are of what was spent before refunds: a group that got back more would push them past 100%.
  const gross = current.reduce((a, [, v]) => a + Math.max(0, v), 0);
  current
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .forEach(([cat, v], i) => {
      const share = percent(v, gross);
      facts.push({ id: `category.top.${i + 1}`, statement: `${nameOf.get(cat) ?? cat} was CHF ${chf(v)}, ${share}% of spending.`, numbers: [chf(v)], percents: [String(share)], counts: [] });
    });

  if (have.length) {
    current
      .map(([cat, v]) => ({ cat, v, b: avg((m) => spend.get(m)?.get(cat) ?? 0) }))
      .filter((x) => x.b > 0 && x.v > 0 && Math.abs(x.v - x.b) >= 5000) // at least CHF 50 of movement
      .sort((a, b) => Math.abs(b.v - b.b) - Math.abs(a.v - a.b) || a.cat.localeCompare(b.cat))
      .slice(0, 2)
      .forEach((x) => {
        const d = x.v - x.b;
        const pct = percent(Math.abs(d), x.b);
        facts.push({
          id: `category.change.${x.cat}`,
          statement: `${nameOf.get(x.cat) ?? x.cat} was CHF ${chf(x.v)}, ${pct}% ${d > 0 ? "above" : "below"} its mean of CHF ${chf(x.b)}.`,
          numbers: [chf(x.v), chf(x.b)],
          percents: [String(pct)],
          counts: [],
        });
      });
  }

  const inc = income.get(month) ?? 0;
  if (inc > 0) {
    const kept = inc - spent;
    facts.push({
      id: "income.balance",
      statement: `Income was CHF ${chf(inc)}; ${kept >= 0 ? "kept" : "overspent"} CHF ${chf(Math.abs(kept))}.`,
      numbers: [chf(inc), chf(Math.abs(kept))],
      percents: [],
      counts: [],
    });
  }
  return { month, baselineMonths, facts };
}

/** Numbers as written in prose: strips thousands apostrophes, keeps decimals. */
export function citedNumbers(text: string): string[] {
  return (text.match(/\d[\d'’]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/['’]/g, ""));
}

/** Wording that carries a quantity or a comparison the numbers do not state: never accepted. */
const QUANTITY_WORDS =
  /\b(?:doubl\w*|twice|thrice|tripl\w*|half|halv\w*|quarter\w*|third|thirds|\w+fold|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|hundred|thousand|million)\b/i;

/** Direction words by meaning. A word is accepted only when a referenced fact's statement says the same. */
const DIRECTIONS: RegExp[] = [
  /\b(?:above|over|more|higher|increas\w*|rose|risen|up|exceed\w*)\b/i,
  /\b(?:below|under|less|lower|decreas\w*|fell|fallen|down|reduc\w*)\b/i,
  /\b(?:kept|saved|saving|surplus)\b/i,
  /\b(?:overspent|deficit)\b/i,
];

const NON_ASCII_NUMBER = /(?![0-9])\p{N}/u;
/** A letter glued to a number ("120k", "3x") is a multiplier or suffix the facts do not state. */
const GLUED_LETTER = /[A-Za-z]/y;

type Unit = "chf" | "percent" | "count" | "none";

/** Longest text the gate looks at. Insight sentences are short; anything longer is refused, not scanned. */
const MAX_TEXT = 2000;

// Unit patterns are sticky and anchored at the number's end. Every quantifier is bounded (no
// adjacent `\s*` groups, no `\s*$` scan from each start), so matching is linear in the text.
const AFTER_PERCENT = /\s{0,3}%/y;
const AFTER_MONTHS = /\s{0,3}-?\s{0,3}months?\b/iy;
const AFTER_CURRENCY = /\s{0,3}(?:CHF|Fr\.?|francs?)\b/iy;

function matchesAt(re: RegExp, s: string, at: number): boolean {
  re.lastIndex = at;
  return re.test(s);
}

/** True when the text just before `at` (ignoring spaces) is "CHF" or "Fr" / "Fr.". Walks back at most a few characters. */
function endsWithCurrency(s: string, at: number): boolean {
  let i = at;
  let spaces = 0;
  while (i > 0 && /\s/.test(s[i - 1]!)) {
    i--;
    if (++spaces > 3) return false;
  }
  const tail = s.slice(Math.max(0, i - 3), i).toLowerCase();
  return tail === "chf" || tail.endsWith("fr") || tail.endsWith("fr.");
}

/**
 * True when every number in `text` appears in the evidence with the same unit and sign,
 * and the text uses no quantity or direction wording the facts do not state.
 * - A CHF amount is "CHF 120", "120 CHF" or has decimals; a whole-franc figure matches "120.00".
 * - A percent needs `%`; a count needs "month(s)". A bare integer has no unit and is refused.
 * - A signed number is refused (the facts carry magnitudes only). "1,234.50" is refused too.
 * - Only the tokens of `months` (the aggregate's own month and baseline) are ignored; any other
 *   date-like digits are checked as numbers.
 * With no evidence nothing is accepted. Pass only the facts the text references, so a number
 * cannot be cited against the wrong fact.
 */
export function citesOnlyEvidence(text: string, facts: Fact[], months: string[] = []): boolean {
  const chfs = new Set<string>();
  const percents = new Set<string>();
  const counts = new Set<string>();
  for (const f of facts) {
    for (const n of f.numbers) {
      chfs.add(n);
      if (n.endsWith(".00")) chfs.add(n.slice(0, -3));
    }
    for (const n of f.percents) percents.add(n);
    for (const n of f.counts) counts.add(n);
  }
  if (!chfs.size && !percents.size && !counts.size) return false;

  if (text.length > MAX_TEXT) return false;
  if (QUANTITY_WORDS.test(text)) return false;
  // Digits and number symbols outside ASCII (Arabic-Indic, fullwidth, fractions like ½) would slip past the number scan.
  if (NON_ASCII_NUMBER.test(text)) return false;
  const stated = facts.map((f) => f.statement).join(" ");
  for (const d of DIRECTIONS) if (d.test(text) && !d.test(stated)) return false;

  let rest = text;
  for (const m of months.filter(isMonth)) rest = rest.replace(new RegExp(`(?<![\\w.-])${m}(?![\\w.-])`, "g"), " ");

  // Every digit must be checked. The scan skips numbers glued to a word or a dot ("CHF999999", "Q4",
  // "CHF.5"); counting digits scanned against digits present refuses any such text. The only digits
  // allowed outside the scan are the aggregate's own months, removed above.
  let scanned = 0;
  for (const m of rest.matchAll(/(?<![\w.])([-−])?\s?(\d[\d'’]*(?:\.\d+)?)/g)) {
    if (m[1]) return false;
    scanned += m[2]!.replace(/\D/g, "").length;
    const n = m[2]!.replace(/['’]/g, "");
    const start = m.index!;
    const end = start + m[0].length;
    let unit: Unit = "none";
    if (matchesAt(AFTER_PERCENT, rest, end)) unit = "percent";
    else if (matchesAt(AFTER_MONTHS, rest, end)) unit = "count";
    else if (matchesAt(AFTER_CURRENCY, rest, end) || endsWithCurrency(rest, start) || n.includes(".")) unit = "chf";
    if (unit !== "none" && !matchesAt(AFTER_CURRENCY, rest, end) && !matchesAt(AFTER_MONTHS, rest, end) && matchesAt(GLUED_LETTER, rest, end)) return false;
    const ok = unit === "chf" ? chfs.has(n) : unit === "percent" ? percents.has(n) : unit === "count" ? counts.has(n) : false;
    if (!ok) return false;
  }
  return scanned === (rest.match(/\d/g) ?? []).length;
}

export interface InsightCandidate {
  text: string;
  /** Ids of the facts the text is about; it may cite numbers from these facts only. */
  factIds: string[];
}

/** Keeps the insights that cite only numbers of the facts they reference; drops the rest. `a.month` and its baseline months may appear as dates. */
export function acceptInsights(candidates: InsightCandidate[], a: Aggregates): { kept: string[]; discarded: string[] } {
  const facts = a.facts;
  const months = [a.month, ...a.baselineMonths];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const kept: string[] = [];
  const discarded: string[] = [];
  for (const c of candidates) {
    const refs = c.factIds.map((id) => byId.get(id));
    const ok = refs.length > 0 && refs.every((f) => f !== undefined) && citesOnlyEvidence(c.text, refs as Fact[], months);
    (ok ? kept : discarded).push(c.text);
  }
  return { kept, discarded };
}
