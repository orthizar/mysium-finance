import Link from "next/link";
import { TxnRow, type Txn } from "@/components/txn-row";
import { backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { money, monthName } from "@/lib/format";
import { thisMonth } from "@/lib/month";
import { spendingFor } from "@/lib/spending";

interface Month {
  month: string;
  income: string | null;
  spending: string | null;
}

export default async function Overview() {
  const cat = await categories();
  const [{ months }, { transactions }, review, spend] = await Promise.all([
    backendJson<{ months: Month[] }>("/v1/summary/monthly"),
    backendJson<{ transactions: Txn[] }>("/v1/transactions?limit=8"),
    backendJson<{ total: number }>("/v1/review"),
    spendingFor(thisMonth(), cat.categories),
  ]);
  if (!months.length) {
    return (
      <section className="mt-16 text-center">
        <h1 className="text-2xl font-semibold">Nothing here yet</h1>
        <p className="mt-2 text-muted-foreground">Upload your PostFinance statements to begin.</p>
        <Link href="/upload" className="mt-6 inline-flex min-h-11 items-center rounded-lg bg-primary px-5 font-medium text-primary-foreground">
          Upload documents
        </Link>
      </section>
    );
  }
  const last = months.slice(-12);
  const cur = months.at(-1)!;
  const inc = Number(cur.income ?? 0);
  const out = Number(cur.spending ?? 0);
  const max = Math.max(...last.flatMap((m) => [Number(m.income ?? 0), Number(m.spending ?? 0)]), 1);
  const tot = last.reduce((a, m) => ({ i: a.i + Number(m.income ?? 0), s: a.s + Number(m.spending ?? 0) }), { i: 0, s: 0 });
  const rate = tot.i ? Math.round(((tot.i - tot.s) / tot.i) * 100) : 0;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{monthName(cur.month)}</h1>
      <ThisMonth spend={spend} />
      {review.total > 0 && (
        <Link href="/review" className="flex min-h-11 items-center justify-between rounded-xl border border-warning/40 bg-warning/10 px-4 py-3">
          <span>{review.total} bookings to categorise</span>
          <span aria-hidden>›</span>
        </Link>
      )}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Money in" value={money(inc, true)} />
        <Stat label="Money out" value={money(out, true)} />
        <Stat label="Savings rate, 12 months" value={`${rate} %`} wide />
      </dl>

      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">Last 12 months</h2>
        <p className="text-xs text-muted-foreground">Transfers between your own accounts are left out.</p>
        <div className="mt-4 flex h-40 items-end gap-1.5" role="img" aria-label="Money in and out per month">
          {last.map((m) => (
            <div key={m.month} className="flex h-full flex-1 flex-col justify-end">
              <div className="flex h-full items-end gap-px">
                <div className="flex-1 rounded-t-sm bg-brand-2" style={{ height: `${(Number(m.income ?? 0) / max) * 100}%` }} />
                <div className="flex-1 rounded-t-sm bg-brand" style={{ height: `${(Number(m.spending ?? 0) / max) * 100}%` }} />
              </div>
              <span className="mt-1 text-center text-[10px] text-muted-foreground">{monthName(m.month).split(" ")[0]}</span>
            </div>
          ))}
        </div>
        <p className="mt-3 flex gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-brand-2" />In</span>
          <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-brand" />Out</span>
        </p>
        <table className="sr-only">
          <caption>Money in and out per month</caption>
          <tbody>
            {last.map((m) => (
              <tr key={m.month}><th>{m.month}</th><td>{money(m.income)}</td><td>{money(m.spending)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-medium">Recent</h2>
          <Link href="/transactions" className="inline-flex min-h-11 items-center text-sm text-brand-ink">All transactions</Link>
        </div>
        <ul className="divide-y divide-border">{transactions.map((t) => <TxnRow key={t.id} t={t} category={cat.label(t.category_id)} />)}</ul>
      </section>
    </div>
  );
}

function Stat({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`rounded-xl border border-border bg-card p-4 ${wide ? "col-span-2 md:col-span-1" : ""}`}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function ThisMonth({ spend }: { spend: Awaited<ReturnType<typeof spendingFor>> }) {
  const budgeted = spend.groups.filter((g) => g.budget != null);
  const spent = spend.groups.reduce((a, g) => a + g.spent, 0);
  const budget = budgeted.reduce((a, g) => a + (g.budget ?? 0), 0);
  const over = budgeted.filter((g) => g.spent > g.budget!);
  return (
    <Link href={`/insights?m=${thisMonth()}`} className="block rounded-xl border border-border bg-card p-4 hover:bg-muted">
      <div className="flex items-baseline justify-between">
        <h2 className="font-medium">Spent this month</h2>
        <span className="text-xl font-semibold tabular-nums">{money(spent, true)}</span>
      </div>
      {budget > 0 ? (
        <>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-track" role="progressbar" aria-label="Budget used" aria-valuenow={Math.round((spent / budget) * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full rounded-full ${spent > budget ? "bg-critical" : "bg-brand"}`} style={{ width: `${Math.min(100, (spent / budget) * 100)}%` }} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {spent <= budget ? `${money(budget - spent, true)} left of ${money(budget, true)} budgeted` : `${money(spent - budget, true)} over budget`}
            {over.length > 0 && ` · over in ${over.map((g) => g.name).join(", ")}`}
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">Set monthly budgets under Insights to track them here.</p>
      )}
    </Link>
  );
}
