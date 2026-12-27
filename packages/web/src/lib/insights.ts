/**
 * The figures of the Insights page, derived from `/v1/spending` rows. Pure: amounts are integer
 * Rappen (spending positive), months are `YYYY-MM`.
 */
import { money } from "./format";
import { addMonths } from "./month";
import { monthHref, monthTitle } from "./period";
import { change, type BookingCounts, type Cat, type Group, type Ledger, type SpendRow } from "./usual";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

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

/** `closing` is in the account's currency, `chf` the same at that day's rate (null without one). */
export interface Balance { account: string; period_end: string; closing: string; chf: string | null }

const lastDay = (ym: string) => `${ym}-${new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate()}`;

/**
 * Month-end balance in francs of all bank accounts for the twelve months to `month`. A month counts
 * only when every account has a statement ending on its last day (or was closed at zero before), so
 * the line never jumps because an account's statements begin. An account with a month-end balance
 * that has no rate is left out of every month, and listed.
 */
export function balanceSeries(balances: Balance[], month: string) {
  const byAccount = new Map<string, Balance[]>();
  for (const b of [...balances].sort((a, b) => a.period_end.localeCompare(b.period_end))) byAccount.set(b.account, [...(byAccount.get(b.account) ?? []), b]);
  const months = Array.from({ length: 12 }, (_, i) => addMonths(month, i - 11));
  const leftOut: string[] = [];
  const included: (number | null)[][] = [];
  for (const [account, list] of byAccount) {
    let unrated = false;
    const values = months.map((m) => {
      const end = lastDay(m);
      const last = list.findLast((b) => b.period_end <= end);
      if (!last) return null;
      if (last.period_end !== end) return last === list.at(-1) && Number(last.closing) === 0 ? 0 : null;
      if (last.chf === null) unrated = true;
      return Number(last.chf);
    });
    if (unrated) leftOut.push(account);
    else included.push(values);
  }
  const series = months.map((m, i) => ({ month: m, value: included.length && included.every((v) => v[i] !== null) ? sum(included.map((v) => v[i]!)) : null }));
  return { series, leftOut };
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

const listed = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

/**
 * The comparisons with usual, from the same groups and months as the "Against usual" panel: the
 * backend's own are replaced, because it averages other months and never pro-rates.
 */
function comparisons(groups: Group[], baseline: string[], partial: boolean): Fact[] {
  const fact = (id: string, statement: string): Fact => ({ id, statement, numbers: [] });
  const out: Fact[] = [];
  const spent = sum(groups.map((g) => g.spent));
  const usual = sum(groups.map((g) => g.net ?? 0));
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
