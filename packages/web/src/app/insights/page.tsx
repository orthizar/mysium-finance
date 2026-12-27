import Link from "next/link";
import { AccountBalances, type OwnBalance } from "@/components/account-balances";
import { Goals, type Goal } from "@/components/goals";
import { LeftOut } from "@/components/left-out";
import { buttonClass } from "@/components/ui/button";
import { ChartFrame } from "@/components/ui/chart-frame";
import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { PeriodControl } from "@/components/ui/period-control";
import { Row, RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { backendJson } from "@/lib/api";
import { short, ticks } from "@/lib/chart";
import { categories } from "@/lib/categories";
import { money } from "@/lib/format";
import { accountName } from "@/lib/household";
import { balanceSeries, factsWithEvidence, incomeSources, yearLines, type Balance, type Fact } from "@/lib/insights";
import { addMonths } from "@/lib/month";
import { missingIn, type Missing } from "@/lib/unconverted";
import { defaultMonth, monthTitle, partialLabel, resolveMonth, todayZurich } from "@/lib/period";
import { againstUsual, elapsed, incomeParts, ledger, savingsRate, usualMonths, type BookingCounts, type SpendRow } from "@/lib/usual";
import { AgainstUsual } from "./_components/against-usual";
import { IncomeParts } from "@/components/income-parts";
import { LineChart } from "./_components/line-chart";
import { SavingsRate } from "./_components/savings-rate";

export const metadata = { title: "Insights" };

interface Spending { rows: SpendRow[]; merchants: { merchant: string | null; category: string; spent: string; n: number }[]; missing: Missing[] }

const shortMonth = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });

/** The rows of a `<table>` behind a chart. `head` and each row start with the label column. */
function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <table className="w-full text-right text-sm tabular-nums">
      <caption className="sr-only">{caption}</caption>
      <thead className="text-muted-foreground">
        <tr>
          {head.map((h, i) => (
            <th key={h} scope="col" className={`py-2 font-medium ${i ? "pl-3" : "text-left"}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, ...cells]) => (
          <tr key={label} className="border-t border-border">
            <th scope="row" className="py-2 text-left font-normal">
              {label}
            </th>
            {cells.map((c, i) => (
              <td key={i} className="py-2 pl-3 whitespace-nowrap">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function Insights({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  const today = todayZurich();
  const month = resolveMonth(m, today);
  const now = today.slice(0, 7);
  // One query for the usual months, the six before for the saving average, and last year's line.
  const from = `${Number(month.slice(0, 4)) - 1}-01`;
  const [{ categories: cats, label }, { rows, missing }, { merchants }, { months }, facts, { budgets }, { goals }, review, { percent }, { balances, accounts }, counts] = await Promise.all([
    categories(),
    backendJson<Spending>(`/v1/spending?from=${from}&to=${now}`),
    backendJson<Spending>(`/v1/spending?from=${month}&to=${month}`),
    backendJson<{ months: { month: string }[] }>("/v1/summary/monthly"),
    backendJson<{ facts: Fact[] }>(`/v1/insights?month=${month}`),
    backendJson<{ budgets: { category_id: string; monthly_limit: string }[] }>("/v1/budgets"),
    backendJson<{ goals: Goal[] }>("/v1/goals"),
    backendJson<{ transactions: { booking_date: string }[] }>("/v1/review"),
    backendJson<{ percent: number | null }>("/v1/savings-goal"),
    backendJson<{ balances: Balance[]; accounts: Omit<OwnBalance, "balance" | "chf">[] }>("/v1/balances"),
    backendJson<BookingCounts>(`/v1/booking-counts?month=${month}`),
  ]);
  const have = new Set(months.map((x) => x.month));
  const marked = [...new Set(review.transactions.map((t) => t.booking_date.slice(0, 7)))];
  const header = (
    <PageHeader title="Insights">
      <PeriodControl month={month} today={today} first={months[0]?.month} marked={marked} />
    </PageHeader>
  );

  const l = ledger(rows, cats);
  const part = elapsed(month, today);
  const partial = partialLabel(month, today);
  const title = monthTitle(month);
  const saving = Array.from({ length: 6 }, (_, i) => addMonths(month, i - 6)).filter((x) => have.has(x));
  const monthlySaving = saving.length ? Math.round(saving.reduce((a, x) => a + l.income(x) - l.spending(x), 0) / saving.length) : null;
  const leftOf = (months: string[], kinds: string[]) => missingIn(missing, months, kinds, cats);
  const goalsPanel = <Goals goals={goals} monthlySaving={monthlySaving} leftOut={leftOf(saving, ["expense", "income"])} />;

  if (!have.has(month))
    return (
      <Page>
        {header}
        <Section>
          <Empty
            title={`No documents cover ${title}`}
            action={
              <Link href="/upload" className={buttonClass({ variant: "primary" })}>
                Upload a statement
              </Link>
            }
          >
            Figures appear here once a statement or card bill with bookings from this month is read.
          </Empty>
        </Section>
        {goalsPanel}
      </Page>
    );

  const baseline = usualMonths(month, have, defaultMonth(today));
  const groups = againstUsual(l, cats, month, baseline, part);
  const pendingSpend = l.unconfirmed(month);
  const note = pendingSpend > 0 ? ` ${money(pendingSpend)} of it is not on a statement yet.` : "";
  const basis = baseline.length
    ? `${title}${partial ? " so far" : ""} against the average of ${baseline.map(monthTitle).join(", ")}${part ? ", pro rata for the days gone except fixed costs" : ""}.${note}`
    : `${title} has no other month to compare with yet.${note}`;
  const evidence = factsWithEvidence(facts.facts, groups, baseline, counts, month, today);
  const parts = incomeParts(l, month);
  const rate = savingsRate(parts.income, parts.spending);
  const year = yearLines(l, month, have);
  const { series: balance, leftOut: unrated } = balanceSeries(balances, month);
  // Each account at its latest closing up to the month shown, in its own currency.
  const own: OwnBalance[] = accounts.flatMap((a) => {
    const last = balances.findLast((b) => b.account === a.id && b.period_end.slice(0, 7) <= month);
    return last ? [{ ...a, balance: last.closing, chf: last.chf }] : [];
  });
  const known = balance.flatMap((b) => (b.value === null ? [] : [b.value]));
  const floor = known.length ? ticks(Math.min(...known), Math.max(...known))[0]! : 0;
  const sources = incomeSources(rows, cats, month);
  const sourced = sources.reduce((a, s) => a + Math.max(0, s.amount), 0);
  const cell = (v: number | null) => (v === null ? "no data" : money(v));

  return (
    <Page>
      {header}

      <Section title="What happened" inset="list">
        <LeftOut
          lines={[
            { label: "Spending", spending: true, items: leftOf([month], ["expense"]) },
            { label: "Income", items: leftOf([month], ["income"]) },
            { label: "Months compared with", spending: true, items: leftOf(baseline, ["expense"]) },
          ]}
        />
        {evidence.length ? (
          <RowList>
            {evidence.map((f) => (
              <Row key={f.id} href={f.href} trailing={<span aria-hidden className="text-muted-foreground">›</span>}>
                <p className="text-pretty">{f.statement}</p>
                <p className="text-sm text-muted-foreground">
                  Based on {f.bookings} booking{f.bookings === 1 ? "" : "s"} in {f.of}
                </p>
              </Row>
            ))}
          </RowList>
        ) : (
          <p className="pb-4 text-sm text-muted-foreground">No spending in {title}, so there is nothing to say about it.</p>
        )}
      </Section>

      <AgainstUsual atLeast={new Set(leftOf([month], ["expense"]).map((m) => m.category.split(".")[0]!))} groups={groups} budgets={new Map(budgets.map((b) => [b.category_id, Number(b.monthly_limit)]))} basis={basis} />

      <div className="grid gap-4 md:gap-5 lg:grid-cols-2">
        <IncomeParts key={month} {...parts} rate={rate} />
        <SavingsRate rate={rate} goal={percent} month={title} />
      </div>

      <Section title="Spending, this year and last">
        <LeftOut lines={[{ label: "Not in the lines", spending: true, items: leftOf([...year.months, ...year.months.map((x) => addMonths(x, -12))], ["expense"]) }]} />
        <ChartFrame
          table={<DataTable caption="Spending per month" head={["Month", String(year.year), String(year.year - 1)]} rows={year.months.map((x, i) => [`${shortMonth(x)}${x === now ? " so far" : ""}`, cell(year.current[i]!), cell(year.previous[i]!)])} />}
        >
          <LineChart
            label={`Spending per month, ${year.year} and ${year.year - 1}`}
            fromZero
            labels={year.months.map(shortMonth)}
            names={year.months.map((x) => `${shortMonth(x)}${x === now ? " so far" : ""}`)}
            series={[
              { name: String(year.year), values: year.current },
              { name: String(year.year - 1), values: year.previous, dashed: true },
            ]}
          />
        </ChartFrame>
      </Section>

      <Section title="Balance">
        {known.length ? (
          <ChartFrame
            note={`Month-end balance of your bank accounts, cards not counted. A month is shown only when every bank account has a statement ending on its last day.${floor ? ` The scale starts at ${money(floor, true)} (${short(floor)}), not at zero.` : ""}`}
            table={<DataTable caption="Month-end balance" head={["Month", "Balance"]} rows={balance.map((b) => [monthTitle(b.month), cell(b.value)])} />}
          >
            <LineChart label="Month-end balance, twelve months" labels={balance.map((b) => shortMonth(b.month))} names={balance.map((b) => monthTitle(b.month))} series={[{ name: "Balance", values: balance.map((b) => b.value) }]} />
          </ChartFrame>
        ) : (
          <p className="py-4 text-sm text-muted-foreground">No month-end balance yet. It needs, for every bank account, a statement ending on the last day of the same month.</p>
        )}
        {unrated.length > 0 && (
          <p className="text-sm text-warning-ink">
            The line leaves out {accounts.filter((a) => unrated.includes(a.id)).map((a) => accountName({ ...a, kind: "account" })).join(", ")}: a month-end without a rate.
          </p>
        )}
        <AccountBalances accounts={own} />
      </Section>

      {/* One panel: a route holds ten glass panels at most. */}
      <Section className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
        <div className="min-w-0">
          <h2 className="flex min-h-11 items-center text-base font-semibold">Income sources</h2>
          {sources.length ? (
            <DataTable caption={`Income in ${title}`} head={["Source", "Amount", "Share"]} rows={sources.map((s) => [s.name, money(s.amount), `${sourced ? Math.round((Math.max(0, s.amount) * 100) / sourced) : 0} %`])} />
          ) : (
            <p className="py-4 text-sm text-muted-foreground">No income in {title}.</p>
          )}
        </div>
        <div className="min-w-0 max-lg:border-t max-lg:border-border max-lg:pt-4">
          <h2 className="flex min-h-11 items-center text-base font-semibold">Top merchants</h2>
          {leftOf([month], ["expense"]).length > 0 && <p className="text-sm text-muted-foreground">Bookings without a rate are not counted here.</p>}
          {merchants.length ? (
            <RowList>
              {merchants.slice(0, 8).map((x) => (
                <Row key={`${x.merchant} ${x.category}`} trailing={<span className="shrink-0 tabular-nums">{money(x.spent, true)}</span>}>
                  <p className="truncate">{x.merchant ?? "No merchant named"}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {label(x.category)} · {x.n}×
                  </p>
                </Row>
              ))}
            </RowList>
          ) : (
            <p className="py-4 text-sm text-muted-foreground">No spending in {title}.</p>
          )}
        </div>
      </Section>

      {goalsPanel}
    </Page>
  );
}
