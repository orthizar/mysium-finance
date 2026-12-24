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
 * Where the income of `month` went, four parts at most, summing to the income. "Saved" is the income
 * not spent. A part that got back more than it spent cannot be a slice: it is listed in `refunds`.
 * When spending exceeds income (`over`) the parts are shares of the spending.
 */
export function incomeParts(l: Ledger, month: string) {
  const rows = l.expenses(month);
  const net = (label: string, match: (id: string) => boolean) => ({ label, amount: -sum(rows.filter((r) => match(r.category)).map((r) => Number(r.amount))) });
  const groups = [
    net("Fixed costs", isFixed),
    net("Everyday", (id) => !isFixed(id) && top(id) !== "leisure"),
    net("Leisure and travel", (id) => !isFixed(id) && top(id) === "leisure"),
  ];
  const income = l.income(month);
  const spent = groups.filter((g) => g.amount > 0);
  const out = sum(spent.map((g) => g.amount));
  const over = out > income;
  const parts = [...spent, ...(!over && income > out ? [{ label: "Saved", amount: income - out }] : [])];
  const refunds = groups.filter((g) => g.amount < 0).map((g) => ({ label: g.label, amount: -g.amount }));
  return { income, spending: l.spending(month), parts, total: sum(parts.map((x) => x.amount)), refunds, over };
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

const lastDay = (ym: string) => `${ym}-${new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate()}`;

/**
 * Month-end balance of all bank accounts for the twelve months to `month`. A month counts only when
 * every known account has a statement ending on its last day (or was closed at zero before), so the
 * line never jumps because an account's statements begin.
 */
export function balanceSeries(balances: Balance[], month: string) {
  const byAccount = new Map<string, Balance[]>();
  for (const b of [...balances].sort((a, b) => a.period_end.localeCompare(b.period_end))) byAccount.set(b.account, [...(byAccount.get(b.account) ?? []), b]);
  return Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(month, i - 11);
    const end = lastDay(m);
    const values = [...byAccount.values()].map((list) => {
      const last = list.findLast((b) => b.period_end <= end);
      if (!last) return null;
      if (last.period_end === end) return Number(last.closing);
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

/** Bookings of a month, each counted once even when a receipt split it over categories. */
export interface BookingCounts { all: number; expense: number; income: number; groups: Record<string, number> }

const listed = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

/**
 * The comparisons with usual, from the same groups and months as the "Against usual" panel: the
 * backend's own are replaced, because it averages other months and never pro-rates.
 */
function comparisons(groups: Group[], baseline: string[], partial: boolean): Fact[] {
  const fact = (id: string, statement: string): Fact => ({ id, statement, numbers: [] });
  const out: Fact[] = [];
  const spent = sum(groups.map((g) => g.spent));
  const usual = sum(groups.map((g) => g.usual ?? 0));
  if (baseline.length && usual > 0 && spent > 0) {
    const delta = spent - usual;
    out.push(fact("spend.vs-baseline", `Spending${partial ? " so far" : ""} was ${money(Math.abs(delta))} (${Math.abs(change(spent, usual)!)}%) ${delta >= 0 ? "above" : "below"} the average of ${listed(baseline.map(monthTitle))}${partial ? ", pro rata" : ""}.`));
  }
  groups
    .filter((g) => g.spent > 0 && (g.usual ?? 0) > 0 && Math.abs(g.spent - g.usual!) >= 5000)
    .slice(0, 2)
    .forEach((g) => out.push(fact(`category.change.${g.id}`, `${g.name} was ${money(g.spent)}, ${Math.abs(change(g.spent, g.usual)!)}% ${g.spent > g.usual! ? "above" : "below"} its usual ${money(g.usual)}.`)));
  return out;
}

/** Up to five facts, each with the number of bookings it rests on. `groups` come from `againstUsual`. */
export function factsWithEvidence(facts: Fact[], groups: Group[], baseline: string[], counts: BookingCounts, month: string, today: string): Evidence[] {
  const all = [...facts.filter((f) => f.id !== "spend.vs-baseline" && !f.id.startsWith("category.change.")), ...comparisons(groups, baseline, month === today.slice(0, 7))];
  const has = (id: string) => all.filter((f) => f.id === id || f.id.startsWith(`${id}.`));
  const groupOf = (f: Fact) =>
    f.id.startsWith("category.change.")
      ? groups.find((g) => g.id === f.id.slice("category.change.".length))
      : f.id.startsWith("category.top.")
        ? groups.find((g) => f.statement.startsWith(`${g.name} was CHF`))
        : undefined;
  const changed = has("category.change").map((f) => groupOf(f)!.id);
  return [
    ...(has("spend.vs-baseline").length ? has("spend.vs-baseline") : has("spend.total")),
    ...has("category.change"),
    ...has("income.balance"),
    // A category already named as a change is not named a second time.
    ...has("category.top").filter((f) => !changed.includes(groupOf(f)?.id ?? "")),
  ]
    .slice(0, 5)
    .map((f) => {
      const group = groupOf(f);
      return {
        id: f.id,
        statement: readable(f.statement),
        bookings: group ? (counts.groups[group.id] ?? 0) : f.id === "income.balance" ? counts.all : counts.expense,
        of: group ? group.name : monthTitle(month),
        href: monthHref("/transactions", group ? `category=${group.id}` : "", month, today),
      };
    });
}
