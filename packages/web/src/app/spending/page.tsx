import Link from "next/link";
import { BudgetEditor } from "@/components/budget-editor";
import { Goals, type Goal } from "@/components/goals";
import { backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { money, monthName } from "@/lib/format";
import { addMonths, thisMonth } from "@/lib/month";
import { spendingFor } from "@/lib/spending";

export const metadata = { title: "Spending" };

export default async function Spending({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(m ?? "") ? m! : thisMonth();
  const { categories: cats, label } = await categories();
  const [{ groups, merchants, monthlySaving }, { goals }] = await Promise.all([
    spendingFor(month, cats),
    backendJson<{ goals: Goal[] }>("/v1/goals"),
  ]);
  const total = groups.reduce((a, g) => a + g.spent, 0);
  const max = Math.max(...groups.map((g) => Math.max(g.spent, g.budget ?? 0, g.usual)), 1);
  const next = addMonths(month, 1);
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <Link href={`/spending?m=${addMonths(month, -1)}`} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border" aria-label="Previous month">‹</Link>
        <h1 className="text-xl font-semibold">{monthName(month)} · {money(total, true)}</h1>
        {next <= thisMonth() ? (
          <Link href={`/spending?m=${next}`} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border" aria-label="Next month">›</Link>
        ) : <span className="min-w-11" />}
      </div>

      <section className="rounded-xl border border-border bg-card px-4">
        <h2 className="sr-only">By category</h2>
        <ul className="divide-y divide-border">
          {groups.map((g) => {
            const over = g.budget != null && g.spent > g.budget;
            const unusual = g.usual > 0 && g.spent > g.usual * 1.5 && g.spent - g.usual > 5000;
            return (
              <li key={g.id} className="py-3">
                <details>
                  <summary className="cursor-pointer list-none">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-medium">{g.name}</span>
                      <span className={`tabular-nums ${over ? "text-critical-ink" : ""}`}>
                        {money(g.spent, true)}{g.budget != null && <span className="text-muted-foreground"> / {money(g.budget, true)}</span>}
                      </span>
                    </div>
                    <div className="relative mt-2 h-2 rounded-full bg-track">
                      <div className={`h-full rounded-full ${over ? "bg-critical" : "bg-brand"}`} style={{ width: `${Math.min(100, (g.spent / max) * 100)}%` }} />
                      {g.budget != null && <div className="absolute top-[-3px] h-[14px] w-0.5 bg-foreground" style={{ left: `${Math.min(100, (g.budget / max) * 100)}%` }} aria-hidden />}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Usually {money(g.usual, true)}
                      {unusual && <span className="text-warning-ink"> · {Math.round((g.spent / g.usual - 1) * 100)} % above usual</span>}
                      {over && <span className="text-critical-ink"> · {money(g.spent - g.budget!, true)} over budget</span>}
                    </p>
                  </summary>
                  <ul className="mt-2 space-y-1 text-sm">
                    {g.subs.map((s) => (
                      <li key={s.id} className="flex justify-between"><span className="text-muted-foreground">{s.name}</span><span className="tabular-nums">{money(s.spent)}</span></li>
                    ))}
                  </ul>
                  <BudgetEditor category={g.id} value={g.budget} />
                </details>
              </li>
            );
          })}
          {!groups.length && <li className="py-6 text-center text-muted-foreground">No spending this month.</li>}
        </ul>
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">Top merchants, last 7 months</h2>
        <ol className="mt-2 space-y-1 text-sm">
          {merchants.slice(0, 10).map((x) => (
            <li key={x.merchant + x.category} className="flex justify-between gap-2">
              <span className="truncate">{x.merchant} <span className="text-muted-foreground">· {label(x.category)} · {x.n}×</span></span>
              <span className="shrink-0 tabular-nums">{money(x.spent, true)}</span>
            </li>
          ))}
        </ol>
      </section>

      <Goals goals={goals} monthlySaving={monthlySaving} />

      <Link href="/fees" className="flex min-h-11 items-center justify-between rounded-xl border border-border bg-card px-4">
        Investment fees <span aria-hidden>›</span>
      </Link>
    </div>
  );
}
