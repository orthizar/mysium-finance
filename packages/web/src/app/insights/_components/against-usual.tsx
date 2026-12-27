import { BudgetEditor } from "@/components/budget-editor";
import { Section } from "@/components/ui/section";
import { money } from "@/lib/format";
import { change, type Group } from "@/lib/usual";

/** The diverging bar is full at this difference from usual. */
const CAP = 60;

/**
 * Every category against its usual amount, the biggest difference first, with its budget. A row
 * opens to its subcategories and the budget editor.
 */
export function AgainstUsual({ groups, budgets, basis, atLeast = new Set() }: { groups: Group[]; budgets: Map<string, number>; basis: string; /** Groups with spending that has no rate: what is shown is the least it was. */ atLeast?: ReadonlySet<string> }) {
  const shown = groups.filter((g) => g.spent || g.usual || budgets.has(g.id) || atLeast.has(g.id));
  const quiet = groups.filter((g) => !shown.includes(g));
  return (
    <Section title="Against usual" inset="list">
      <p className="text-sm text-muted-foreground">{basis}</p>
      {!shown.length && <p className="py-4 text-sm text-muted-foreground">No spending this month.</p>}
      <ul className="mt-2 divide-y divide-border">
        {shown.map((g) => {
          const budget = budgets.get(g.id) ?? null;
          const over = budget !== null && g.spent > budget;
          const pct = change(g.spent, g.usual);
          const least = atLeast.has(g.id) ? "at least " : "";
          const half = pct === null ? 0 : (Math.min(CAP, Math.abs(pct)) / CAP) * 50;
          return (
            <li key={g.id}>
              <details className="group">
                <summary className="-mx-2 grid min-h-14 cursor-pointer list-none grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-lg px-2 py-2 hover:bg-muted sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]">
                  <span className="min-w-0">
                    <span className="flex items-center gap-2 font-medium">
                      {g.name}
                      <span aria-hidden className="text-muted-foreground transition-transform group-open:rotate-90">
                        ›
                      </span>
                    </span>
                    <span className="block text-sm text-muted-foreground">{g.refunded ? "usually more comes back than is spent" : g.usual === null ? "nothing to compare with" : `usual ${money(g.usual, true)}`}</span>
                  </span>
                  <span aria-hidden className="relative order-last col-span-2 h-6 sm:order-none sm:col-span-1">
                    <span className="absolute inset-y-0 left-1/2 w-px bg-input" />
                    {pct !== null && pct !== 0 && (
                      <span className={`absolute top-2 h-2 rounded-full ${pct > 0 ? "left-1/2 bg-chart-1" : "right-1/2 bg-muted-foreground"}`} style={{ width: `${half}%` }} />
                    )}
                  </span>
                  <span className="text-right">
                    <span className="block font-medium tabular-nums">
                      {least}
                      {money(g.spent, true)}
                    </span>
                    <span className="block text-sm whitespace-nowrap text-muted-foreground">
                      {g.spent < 0 ? "more back than spent" : pct === null ? (g.spent > 0 && g.usual !== null ? "new" : "") : pct === 0 ? "as usual" : `${Math.abs(pct)} % ${pct > 0 ? "above" : "below"}`}
                    </span>
                  </span>
                  {budget !== null && (
                    <span className="order-last col-span-full block">
                      <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-track">
                        <span className={`block h-full rounded-full ${over ? "bg-critical" : "bg-chart-1"}`} style={{ width: `${Math.max(0, Math.min(100, (g.spent * 100) / budget))}%` }} />
                      </span>
                      <span className={`block text-sm ${over ? "text-critical-ink" : "text-muted-foreground"}`}>
                        {over ? `${least}${money(g.spent - budget, true)} over the budget of ${money(budget, true)}` : `${least ? "at most " : ""}${money(budget - g.spent, true)} left of the budget of ${money(budget, true)}`}
                      </span>
                    </span>
                  )}
                </summary>
                <div className="pb-3">
                  {g.subs.length > 0 && (
                    <ul className="space-y-1 py-1 text-sm">
                      {g.subs.map((s) => (
                        <li key={s.id} className="flex justify-between gap-3">
                          <span className="text-muted-foreground">{s.name}</span>
                          <span className="tabular-nums">{money(s.spent)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <BudgetEditor category={g.id} value={budget} />
                </div>
              </details>
            </li>
          );
        })}
      </ul>
      {quiet.length > 0 && (
        <details className="border-t border-border">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-brand-ink">Set a budget for another category</summary>
          <ul className="pb-2">
            {quiet.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm">{g.name}</span>
                <BudgetEditor category={g.id} value={null} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}
