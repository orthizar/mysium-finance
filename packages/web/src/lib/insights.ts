/**
 * The figures of the Insights page, derived from `/v1/spending` rows. Pure: amounts are integer
 * Rappen (spending positive), months are `YYYY-MM`.
 */
import { money } from "./format";
import { addMonths } from "./month";
import { monthHref, monthTitle } from "./period";

export interface SpendRow { month: string; category: string; amount: string; n: number }
export interface Cat { id: string; name: string; kind: string; parent?: string }

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const top = (id: string) => id.split(".")[0]!;

/** Costs that arrive once a month in full, so the current month does not pro-rate them. */
const FIXED = ["housing.rent", "housing.energy", "health.insurance", "communication", "finance.insurance"];
export const isFixed = (id: string) => FIXED.includes(id) || FIXED.includes(top(id));

export function ledger(rows: SpendRow[], cats: Cat[]) {
  const kind = new Map(cats.map((c) => [c.id, c.kind]));
  const of = (month: string, k: string) => rows.filter((r) => r.month === month && kind.get(r.category) === k);
  return {
    expenses: (month: string) => of(month, "expense"),
    income: (month: string) => sum(of(month, "income").map((r) => Number(r.amount))),
    spending: (month: string) => -sum(of(month, "expense").map((r) => Number(r.amount))),
  };
}
export type Ledger = ReturnType<typeof ledger>;

/**
 * The months "usual" is the mean of (spec 3.1): the three before `month`, or the three after it when
 * fewer than three exist. `have` holds the months with documents; `last` is the last complete month.
 */
export function usualMonths(month: string, have: ReadonlySet<string>, last: string): string[] {
  const before = [-3, -2, -1].map((i) => addMonths(month, i)).filter((m) => have.has(m));
  if (before.length === 3) return before;
  const after = [1, 2, 3].map((i) => addMonths(month, i)).filter((m) => m <= last && have.has(m));
  return after.length ? after : before;
}

/** How far into `month` today is, for pro-rating; nothing for a complete month. */
export function elapsed(month: string, today: string): { day: number; days: number } | undefined {
  if (month !== today.slice(0, 7)) return undefined;
  const [y, m] = month.split("-").map(Number);
  return { day: Number(today.slice(8, 10)), days: new Date(Date.UTC(y!, m!, 0)).getUTCDate() };
}

export interface Group {
  id: string;
  name: string;
  spent: number;
  /** `null` when there is no month to compare with. */
  usual: number | null;
  subs: { id: string; name: string; spent: number }[];
}

/** Every expense group of `month` against its usual, the biggest difference first. */
export function againstUsual(l: Ledger, cats: Cat[], month: string, baseline: string[], part?: { day: number; days: number }): Group[] {
  const spentIn = (m: string, match: (id: string) => boolean) => -sum(l.expenses(m).filter((r) => match(r.category)).map((r) => Number(r.amount)));
  // Summed over the baseline first and rounded once.
  const usualOf = (match: (id: string) => boolean) => {
    const fixed = sum(baseline.map((m) => spentIn(m, (id) => match(id) && isFixed(id))));
    const rest = sum(baseline.map((m) => spentIn(m, (id) => match(id) && !isFixed(id))));
    return Math.round((fixed + (part ? (rest * part.day) / part.days : rest)) / baseline.length);
  };
  return cats
    .filter((c) => !c.parent && c.kind === "expense")
    .map((g) => {
      const mine = (id: string) => top(id) === g.id;
      const subs = cats
        .filter((c) => c.parent === g.id)
        .map((c) => ({ id: c.id, name: c.name, spent: spentIn(month, (id) => id === c.id) }))
        .filter((s) => s.spent !== 0)
        .sort((a, b) => b.spent - a.spent);
      return { id: g.id, name: g.name, spent: spentIn(month, mine), usual: baseline.length ? usualOf(mine) : null, subs };
    })
    .sort((a, b) => Math.abs(b.spent - (b.usual ?? 0)) - Math.abs(a.spent - (a.usual ?? 0)) || b.spent - a.spent);
}

/** Whole percent above (positive) or below usual; nothing without a usual amount to divide by. */
export const change = (spent: number, usual: number | null) => (usual && usual > 0 ? Math.round(((spent - usual) * 100) / usual) : null);

/** Share of income not spent, in whole percent; negative when overspent, nothing without income. */
export const savingsRate = (income: number, spending: number) => (income > 0 ? Math.round(((income - spending) * 100) / income) : null);

/**
 * Where the income of `month` went, four parts at most. "Saved" is what was not spent; when spending
 * exceeds income there is none and the parts are shares of the spending.
 */
export function incomeParts(l: Ledger, month: string) {
  const rows = l.expenses(month);
  const of = (match: (id: string) => boolean) => Math.max(0, -sum(rows.filter((r) => match(r.category)).map((r) => Number(r.amount))));
  const income = l.income(month);
  const spending = l.spending(month);
  const parts = [
    { label: "Fixed costs", amount: of(isFixed) },
    { label: "Everyday", amount: of((id) => !isFixed(id) && top(id) !== "leisure") },
    { label: "Leisure and travel", amount: of((id) => top(id) === "leisure") },
    { label: "Saved", amount: Math.max(0, income - spending) },
  ].filter((p) => p.amount > 0);
  return { income, spending, parts, total: sum(parts.map((p) => p.amount)) };
}

export function incomeSources(l: SpendRow[], cats: Cat[], month: string) {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const amounts = new Map<string, number>();
  for (const r of l) {
    const c = byId.get(r.category);
    if (r.month === month && c?.kind === "income") amounts.set(c.name, (amounts.get(c.name) ?? 0) + Number(r.amount));
  }
  return [...amounts].map(([name, amount]) => ({ name, amount })).filter((s) => s.amount !== 0).sort((a, b) => b.amount - a.amount);
}

/** Spending per month from January to `month`, and the same months a year earlier. A month without documents is a gap. */
export function yearLines(l: Ledger, month: string, have: ReadonlySet<string>) {
  const year = Number(month.slice(0, 4));
  const months = Array.from({ length: Number(month.slice(5)) }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const at = (m: string) => (have.has(m) ? l.spending(m) : null);
  return { year, months, current: months.map(at), previous: months.map((m) => at(addMonths(m, -12))) };
}

export interface Balance { account: string; period_end: string; closing: string }

/**
 * Month-end balance of all bank accounts for the twelve months to `month`. A month counts only when
 * every account known by then has a statement ending in it (or was closed at zero before it).
 */
export function balanceSeries(balances: Balance[], month: string) {
  const byAccount = new Map<string, Balance[]>();
  for (const b of [...balances].sort((a, b) => a.period_end.localeCompare(b.period_end))) byAccount.set(b.account, [...(byAccount.get(b.account) ?? []), b]);
  return Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(month, i - 11);
    const values = [...byAccount.values()]
      .filter((list) => list[0]!.period_end.slice(0, 7) <= m)
      .map((list) => {
        const last = list.findLast((b) => b.period_end.slice(0, 7) <= m)!;
        if (last.period_end.slice(0, 7) === m) return Number(last.closing);
        return last === list.at(-1) && Number(last.closing) === 0 ? 0 : null;
      });
    return { month: m, value: values.length && values.every((v) => v !== null) ? sum(values as number[]) : null };
  });
}

export interface Fact { id: string; statement: string; numbers: string[] }

/** A fact's fixed sentence with the month named and the amounts written as everywhere else. */
export const readable = (statement: string) =>
  statement
    .replace(/CHF (\d+)\.(\d{2})/g, (_, francs, rappen) => money(`${francs}${rappen}`))
    .replace(/\b\d{4}-(0[1-9]|1[0-2])\b/g, (m) => monthTitle(m))
    .replace(/\b1 month\(s\)/g, "1 month")
    .replace(/month\(s\)/g, "months");

export interface Evidence { id: string; statement: string; bookings: number; of: string; href: string }

/**
 * Up to five facts, each with the bookings it rests on. In an unfinished month the comparisons are
 * left out: the backend compares with whole months.
 */
export function factsWithEvidence(facts: Fact[], rows: SpendRow[], cats: Cat[], month: string, today: string): Evidence[] {
  const l = ledger(rows, cats);
  const usable = month === today.slice(0, 7) ? facts.filter((f) => f.id !== "spend.vs-baseline" && !f.id.startsWith("category.change.")) : facts;
  const has = (id: string) => usable.filter((f) => f.id === id || f.id.startsWith(`${id}.`));
  const picked = [
    ...(has("spend.vs-baseline").length ? has("spend.vs-baseline") : has("spend.total")),
    ...has("category.change"),
    ...has("income.balance"),
    // A category already named as a change is not named a second time.
    ...has("category.top").filter((t) => !has("category.change").some((c) => t.statement.split(" was CHF")[0] === c.statement.split(" was CHF")[0])),
  ].slice(0, 5);
  const count = (match: (r: SpendRow) => boolean) => sum(l.expenses(month).filter(match).map((r) => r.n));
  return picked.map((f) => {
    const group = f.id.startsWith("category.change.")
      ? cats.find((c) => c.id === f.id.slice("category.change.".length))
      : f.id.startsWith("category.top.")
        ? cats.find((c) => !c.parent && f.statement.startsWith(`${c.name} was CHF`))
        : undefined;
    const incomes = f.id === "income.balance" ? sum(rows.filter((r) => r.month === month && cats.some((c) => c.id === r.category && c.kind === "income")).map((r) => r.n)) : 0;
    return {
      id: f.id,
      statement: readable(f.statement),
      bookings: group ? count((r) => top(r.category) === group.id) : count(() => true) + incomes,
      of: group ? group.name : monthTitle(month),
      href: monthHref("/transactions", group ? `category=${group.id}` : "", month, today),
    };
  });
}
