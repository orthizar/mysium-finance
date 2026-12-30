import { CATEGORIES, HINTS, SEEDS, UNCATEGORISED } from "./categories";

const EXPENSE = new Set(CATEGORIES.filter((c) => c.kind === "expense").map((c) => c.id));
const INCOME = new Set(CATEGORIES.filter((c) => c.kind === "income").map((c) => c.id));

/**
 * No automatic layer files money out as income. A salary correction or clawback is money out that may
 * belong there, but only a person can tell: it stays open for review, and their choice or rule decides.
 */
export const fitsDirection = (category: string, amount: number) => !(amount < 0 && INCOME.has(category));

export interface TxnIn {
  id: string;
  amount: number;
  text: string;
  details: string[];
  counterparty: string;
  hint: string | null;
}

export interface Rule {
  field: "merchant" | "counterparty" | "text" | "hint";
  pattern: string;
  category_id: string;
}

export interface Label {
  category: string;
  source: "transfer" | "rule" | "seed" | "model";
  confidence: number;
}

const CHAINS = /^(COOP PRONTO|COOP|MIGROS|MIGROLINO|LIDL|ALDI|DENNER|VOLG|SBB|IKEA|MCDONALD|BP|SHELL|AVIA|APPLE|GOOGLE|AMAZON|GALAXUS|DIGITEC|PAYPAL)\b/;

/** A stable merchant key: chains collapse to their name, others to the first two words. */
export function merchantKey(counterparty: string): string {
  const s = counterparty
    .toUpperCase()
    .replace(/^(LSP|SUMUP|PAYPAL|SQ|ZTL|PFTWINT)\s*\*?\s*/, "")
    .replace(/[^A-ZÄÖÜ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chain = CHAINS.exec(s);
  if (chain) return chain[1]!;
  return s.split(" ").filter((w) => w.length > 2).slice(0, 2).join(" ") || s;
}

// Two alternatives, grouped so the anchor visibly belongs to the first only.
const TRANSFER_OWN = /(?:^KONTOÜBERTRAG)|(?:ÜBERTRAG (?:AUF|VON))/i;
// The last: a phone's "Debit booked" that paid one's own card (RFC 0010, server's settle.ts).
const TRANSFER_CARD = /^Payment to own card$|LADUNG KREDITKARTENKONTO|Online Ladung Kartenkonto|^Ihre Zahlung|POSTFINANCE.*(KREDITKARTEN|CREDIT CARDS)/i;

/**
 * Deterministic layers, in order: own transfers, user rules, seed rules, card hints,
 * direction heuristics. Returns undefined where only the model (or a person) can say.
 * `salary` holds the merchant keys of `salarySources`.
 */
export function ruleLabel(t: TxnIn, rules: Rule[], ownNames: string[], ownAccounts: string[], salary = new Set<string>()): Label | undefined {
  const all = [t.text, ...t.details].join(" ");
  if (TRANSFER_CARD.test(all)) return { category: "transfer.card", source: "transfer", confidence: 1 };
  if (TRANSFER_OWN.test(t.text) || ownAccounts.some((a) => all.replace(/\s/g, "").includes(a)) ||
      ownNames.some((n) => t.counterparty.normalize("NFC").toUpperCase().replace(/[^\p{L} ]/gu, " ").replace(/\s+/g, " ").includes(n))) {
    return { category: "transfer.own", source: "transfer", confidence: 1 };
  }
  const m = merchantKey(t.counterparty);
  const fields = { merchant: m, counterparty: t.counterparty, text: all, hint: t.hint ?? "" };
  for (const r of rules) {
    if (fields[r.field].toUpperCase().includes(r.pattern.toUpperCase())) return { category: r.category_id, source: "rule", confidence: 1 };
  }
  const pay: Label | undefined = t.amount > 0 && salary.has(m) ? { category: "income.salary", source: "seed", confidence: 0.9 } : undefined;
  for (const [re, cat] of SEEDS) {
    if ((!re.test(t.counterparty) && !re.test(m)) || !fitsDirection(cat, t.amount)) continue;
    // A seed names what money is spent on: salary-sized pay from a salary source (a school, a hospital) is not
    // that. Smaller credits stay refunds, and cash paid in is not pay.
    // Insurers, tax offices and shops also pay back large sums regularly: there the booking itself must say it is pay.
    if (pay && t.amount >= SALARY_MIN && cat !== "other.cash" && CATEGORIES.some((c) => c.id === cat && c.kind === "expense") &&
        (!REFUNDER.test(cat) || PAY_TEXT.test(all.normalize("NFC")))) return pay;
    return { category: cat, source: "seed", confidence: 0.95 };
  }
  if (t.hint) for (const [re, cat] of HINTS) if (re.test(t.hint)) return { category: cat, source: "seed", confidence: 0.9 };
  if (/TWINT GELD EMPFANGEN/i.test(all) && t.amount > 0) return { category: "income.received", source: "seed", confidence: 0.85 };
  if (/TWINT GELD SENDEN/i.test(all) && t.amount < 0) return { category: "other.payments", source: "seed", confidence: 0.85 };
  return pay;
}

const SALARY_MIN = 50000;
const REFUNDER = /^(health\.(insurance|pharmacy)|finance\.taxes|shopping\.|food\.groceries|housing\.furnishing)/;
// The word may end a compound (Monatslohn) but not start another one (Lohnsteuer).
const PAY_TEXT = /(?:LOHN|SALÄR|SALAER|GEHALT|SALAIRE|STIPENDIO)(?:ZAHLUNG)?(?!\p{L})/iu;

/**
 * Salary: money in from one counterparty, in at least 4 different months, each over CHF 500.
 * Returns the counterparty merchant keys that qualify.
 */
export function salarySources(txns: { amount: number; counterparty: string; month: string }[]): Set<string> {
  const months = new Map<string, Set<string>>();
  for (const t of txns) {
    if (t.amount < SALARY_MIN) continue;
    const k = merchantKey(t.counterparty);
    (months.get(k) ?? months.set(k, new Set()).get(k)!).add(t.month);
  }
  return new Set([...months].filter(([, m]) => m.size >= 4).map(([k]) => k));
}

const tokens = (t: TxnIn) =>
  [merchantKey(t.counterparty), t.text, t.hint ?? "", t.amount > 0 ? "__IN" : "__OUT"]
    .join(" ")
    .toUpperCase()
    .split(/[^A-ZÄÖÜ_]+/)
    .filter((w) => w.length > 2);

/** Multinomial naive Bayes over merchant/text tokens, Laplace-smoothed. */
export class Classifier {
  private counts = new Map<string, Map<string, number>>();
  private totals = new Map<string, number>();
  private docs = new Map<string, number>();
  private vocab = new Set<string>();
  private merchants = new Map<string, Set<string>>();
  private n = 0;

  train(t: TxnIn, category: string) {
    this.n++;
    this.docs.set(category, (this.docs.get(category) ?? 0) + 1);
    const c = this.counts.get(category) ?? this.counts.set(category, new Map()).get(category)!;
    const m = this.merchants.get(category) ?? this.merchants.set(category, new Set()).get(category)!;
    m.add(merchantKey(t.counterparty));
    for (const w of tokens(t)) {
      this.vocab.add(w);
      c.set(w, (c.get(w) ?? 0) + 1);
      this.totals.set(category, (this.totals.get(category) ?? 0) + 1);
    }
  }

  predict(t: TxnIn): { category: string; confidence: number } | undefined {
    // With one category the probability is 1 whatever the booking says: that is no evidence.
    if (this.docs.size < 2) return undefined;
    const ws = tokens(t);
    const V = this.vocab.size;
    const scores: [string, number][] = [];
    for (const [cat, d] of this.docs) {
      const c = this.counts.get(cat)!;
      const tot = this.totals.get(cat) ?? 0;
      let s = Math.log(d / this.n);
      for (const w of ws) s += Math.log(((c.get(w) ?? 0) + 1) / (tot + V));
      scores.push([cat, s]);
    }
    const max = Math.max(...scores.map((x) => x[1]));
    const z = scores.reduce((a, [, s]) => a + Math.exp(s - max), 0);
    const [best, bs] = scores.reduce((a, b) => (b[1] > a[1] ? b : a));
    if (!fitsDirection(best, t.amount)) return undefined;
    // Money in under an expense category is netted against spending as a refund. Words alone do not
    // show that: an unknown salary lands on whichever category has the fewest words. A refund comes
    // from a merchant already booked in that category.
    if (t.amount > 0 && EXPENSE.has(best) && !this.merchants.get(best)!.has(merchantKey(t.counterparty))) return undefined;
    return { category: best, confidence: Math.exp(bs - max) / z };
  }
}

export const VALID = new Set(CATEGORIES.map((c) => c.id));
export { UNCATEGORISED };
