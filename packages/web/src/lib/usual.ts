/**
 * The Overview's numbers, from `/v1/spending` rows (netted of paybacks, integer Rappen).
 *
 * "Usual" (UI rework spec 3.1): the mean of the three previous complete months with bookings, the
 * following ones when fewer than three exist. For the current month it is pro-rated by the days
 * elapsed; fixed costs such as rent are not. The Insights page computes the same.
 */
import type { Category } from "./categories";
import { addMonths } from "./month";

export interface SpendRow {
  month: string;
  category: string;
  /** Signed Rappen: expenses negative, income positive. */
  amount: string;
  n: number;
}

/** Costs that arrive once a month in full, so the current month does not pro-rate them; also the "Fixed costs" share of income. */
const FIXED = ["housing.rent", "housing.energy", "health.insurance", "communication", "finance.insurance"];
export const isFixed = (id: string) => FIXED.includes(id) || FIXED.includes(id.split(".")[0]!);

/** A group must move by this much to be worth naming: CHF 50. */
const NOTABLE = 5000;

/** The months "usual" is the mean of: the three before `month`, or those after it when fewer than three exist. `have` lists the months with bookings. */
export function baseMonths(month: string, today: string, have: readonly string[]): string[] {
  const complete = new Set(have.filter((m) => m < today.slice(0, 7)));
  const around = (offsets: number[]) => offsets.map((i) => addMonths(month, i)).filter((m) => complete.has(m));
  const before = around([-3, -2, -1]);
  if (before.length === 3) return before;
  const after = around([1, 2, 3]);
  return after.length ? after : before;
}

export interface Group {
  id: string;
  name: string;
  spent: number;
  usual: number | null;
  /** Bookings in the month. */
  n: number;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** `a / b` rounded half up, for Rappen. */
const div = (a: number, b: number) => Math.floor((2 * a + b) / (2 * b));

export function monthSummary(rows: SpendRow[], cats: Category[], month: string, today: string, have: readonly string[]) {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const base = baseMonths(month, today, have);
  const partial = month === today.slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const length = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const elapsed = partial ? Number(today.slice(8, 10)) : length;

  const at = (mo: string, id: string) => sum(rows.filter((r) => r.month === mo && r.category === id).map((r) => Number(r.amount)));
  const expenses = cats
    .filter((c) => c.parent && c.kind === "expense")
    .map((c) => ({ ...c, spent: -at(month, c.id) || 0, before: -sum(base.map((mo) => at(mo, c.id))) || 0, n: sum(rows.filter((r) => r.month === month && r.category === c.id).map((r) => r.n)) }));

  const groups: Group[] = cats
    .filter((c) => !c.parent && c.kind === "expense")
    .map((g) => {
      const mine = expenses.filter((c) => c.parent === g.id);
      // Summed over the baseline first and rounded once.
      const fixed = sum(mine.filter((c) => isFixed(c.id)).map((c) => c.before));
      const rest = sum(mine.filter((c) => !isFixed(c.id)).map((c) => c.before));
      const usual = base.length ? div(fixed * length + rest * elapsed, base.length * length) : null;
      return { id: g.id, name: g.name, spent: sum(mine.map((c) => c.spent)), usual, n: sum(mine.map((c) => c.n)) };
    });

  const spent = sum(groups.map((g) => g.spent));
  const usual = base.length ? sum(groups.map((g) => g.usual!)) : null;
  const income = sum(rows.filter((r) => r.month === month && byId.get(r.category)?.kind === "income").map((r) => Number(r.amount)));

  const movers = groups
    .filter((g) => g.id !== "other" && g.usual !== null && Math.abs(g.spent - g.usual) >= NOTABLE)
    .sort((a, b) => Math.abs(b.spent - b.usual!) - Math.abs(a.spent - a.usual!) || a.id.localeCompare(b.id));

  const fixed = sum(expenses.filter((c) => isFixed(c.id)).map((c) => c.spent));
  const leisure = sum(expenses.filter((c) => c.parent === "leisure" && !isFixed(c.id)).map((c) => c.spent));
  // A category that refunds pushed below zero takes no share of the ring.
  const parts = [
    { id: "fixed", name: "Fixed costs", amount: Math.max(0, fixed) },
    { id: "everyday", name: "Everyday", amount: Math.max(0, spent - fixed - leisure) },
    { id: "leisure", name: "Leisure and travel", amount: Math.max(0, leisure) },
    { id: "saved", name: "Saved", amount: Math.max(0, income - spent) },
  ];

  const uncategorised = expenses.find((c) => c.id === "other.uncategorised");
  const largest = [...groups].sort((a, b) => b.spent - a.spent)[0];

  return {
    base,
    partial,
    elapsed,
    spent,
    usual,
    income,
    groups,
    movers,
    parts,
    largest: largest && largest.spent > 0 ? largest : null,
    uncategorised: uncategorised?.spent ?? 0,
    bookings: sum(rows.filter((r) => r.month === month).map((r) => r.n)),
  };
}

/** Whole percent above (positive) or below `usual`; null when there is nothing to compare with. */
export const against = (spent: number, usual: number | null) => (usual && usual > 0 ? Math.round(((spent - usual) * 100) / usual) : null);
