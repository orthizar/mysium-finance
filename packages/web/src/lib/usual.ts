/**
 * What Overview and Insights share, from `/v1/spending` rows: "usual" (UI rework spec 3.1), the fixed
 * costs and where the income went. Pure: amounts are integer Rappen (spending positive), months are
 * `YYYY-MM`.
 */
import { addMonths } from "./month";

export interface SpendRow { month: string; category: string; amount: string; n: number; /** The part no statement lists yet. */ unconfirmed?: string }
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
    unconfirmed: (month: string) => 0 - sum(of(month, "expense").map((r) => Number(r.unconfirmed ?? 0))),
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
  /** `null` without a month to compare with, or when refunds outweighed spending: there is no negative "usual". */
  usual: number | null;
  /** The mean as booked, refunds netted, possibly negative: what a total over groups adds up. */
  net: number | null;
  /** More came back than was spent in the usual months. */
  refunded: boolean;
  subs: { id: string; name: string; spent: number }[];
}

/** Every expense group of `month` against its usual, the biggest difference first. */
export function againstUsual(l: Ledger, cats: Cat[], month: string, baseline: string[], part?: { day: number; days: number }): Group[] {
  const spentIn = (m: string, match: (id: string) => boolean) => -sum(l.expenses(m).filter((r) => match(r.category)).map((r) => Number(r.amount)));
  // Summed over the baseline first and rounded once.
  const usualOf = (match: (id: string) => boolean) => {
    const fixed = sum(baseline.map((m) => spentIn(m, (id) => match(id) && isFixed(id))));
    const rest = sum(baseline.map((m) => spentIn(m, (id) => match(id) && !isFixed(id))));
    // Rounded half up in integers: a float here could tip a half Rappen the other way.
    const { day, days } = part ?? { day: 1, days: 1 };
    return Math.floor((2 * (fixed * days + rest * day) + baseline.length * days) / (2 * baseline.length * days));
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
      const net = baseline.length ? usualOf(mine) : null;
      return { id: g.id, name: g.name, spent: spentIn(month, mine), ...usualFrom(net), subs };
    })
    .sort((a, b) => Math.abs(b.spent - (b.usual ?? 0)) - Math.abs(a.spent - (a.usual ?? 0)) || b.spent - a.spent);
}

/** A netted mean as something to compare with: below zero it is not spending. */
export const usualFrom = (net: number | null) => ({ usual: net !== null && net < 0 ? null : net, net, refunded: net !== null && net < 0 });

/** Whole percent above (positive) or below usual; nothing without a usual amount to divide by, or when more came back than was spent. */
export const change = (spent: number, usual: number | null) => (usual && usual > 0 && spent >= 0 ? Math.round(((spent - usual) * 100) / usual) : null);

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

/** Bookings of a month, each counted once even when a receipt split it over categories. */
export interface BookingCounts { all: number; expense: number; income: number; groups: Record<string, number> }
