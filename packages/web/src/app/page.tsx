import Link from "next/link";
import { Suspense } from "react";
import { BalanceChart } from "@/components/balance-chart";
import { buttonClass } from "@/components/ui/button";
import { ChartFrame } from "@/components/ui/chart-frame";
import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { PeriodControl } from "@/components/ui/period-control";
import { Row, RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { SectionSkeleton } from "@/components/ui/skeleton";
import { backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { day, money } from "@/lib/format";
import { addMonths } from "@/lib/month";
import { monthHref, monthTitle, resolveMonth, todayZurich } from "@/lib/period";
import { against, monthSummary, type Counts, type SpendRow } from "@/lib/usual";

interface MonthInfo {
  month: string;
  n: number;
  uncategorised: number;
}

export default async function Overview({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  const today = todayZurich();
  const month = resolveMonth(m, today);
  const { months } = await backendJson<{ months: MonthInfo[] }>("/v1/bookings/months");
  if (!months.length) {
    return (
      <Page>
        <PageHeader title="Overview" />
        <Section>
          <Empty title="Nothing here yet" action={<Link href="/upload" className={buttonClass({ variant: "primary" })}>Upload documents</Link>}>
            Upload a bank statement or card bill to begin.
          </Empty>
        </Section>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title="Overview">
        <PeriodControl month={month} today={today} first={months[0]!.month} marked={months.filter((x) => x.uncategorised).map((x) => x.month)} />
      </PageHeader>
      <Suspense
        key={month}
        fallback={
          <div className="grid gap-4 md:gap-5 lg:grid-cols-12">
            <div className="lg:col-span-8"><SectionSkeleton rows={4} /></div>
            <div className="lg:col-span-4"><SectionSkeleton rows={3} /></div>
          </div>
        }
      >
        <Month month={month} today={today} months={months} />
      </Suspense>
    </Page>
  );
}

async function Month({ month, today, months }: { month: string; today: string; months: MonthInfo[] }) {
  const info = months.find((x) => x.month === month);
  const name = monthTitle(month);
  if (!info) {
    return (
      <Section>
        <Empty title={`No documents cover ${name}`} action={<Link href="/upload" className={buttonClass({ variant: "primary" })}>Upload a statement</Link>}>
          Upload a statement for this month, or choose another month.
        </Empty>
      </Section>
    );
  }
  const have = months.map((x) => x.month);
  const [{ rows }, balance, { categories: cats }, counts] = await Promise.all([
    // Three months either side: what "usual" may rest on.
    backendJson<{ rows: SpendRow[] }>(`/v1/spending?from=${addMonths(month, -3)}&to=${addMonths(month, 3)}`),
    backendJson<{ days: { day: string; balance: string }[]; accounts: number; left: number }>(`/v1/bookings/balance?month=${month}`),
    categories(),
    backendJson<Counts>(`/v1/bookings/counts?month=${month}`),
  ]);
  const s = monthSummary(rows, cats, month, today, have, counts);
  const pct = against(s.spent, s.usual);
  const top = s.movers[0];
  const status = pct === null ? "No earlier month to compare with yet." : Math.abs(pct) < 4 ? "About usual." : `${Math.abs(pct)} % ${pct > 0 ? "more" : "less"} than usual.`;
  const to = (path: string, extra = "") => monthHref(path, extra, month, today);
  const short = name.replace(/ \d{4}$/, "");

  return (
    <div className="grid gap-4 md:gap-5 lg:grid-cols-12">
      <Section className="lg:col-span-8" title={`Spent in ${short}${s.partial ? " so far" : ""}`} action={<Link href={to("/insights")} className="inline-flex min-h-11 items-center text-sm text-brand-ink">Open insights</Link>}>
        <p className="text-hero font-semibold">{money(s.spent)}</p>
        <p className="mt-2 text-pretty">
          {status}
          {top && ` ${top.name} ${top.spent > top.usual! ? "rose" : "fell"} most.`}
        </p>
        <Meter spent={s.spent} usual={s.usual} income={s.income} />
        {s.usual !== null && (
          <p className="mt-3 text-sm text-muted-foreground">
            Usual is the mean of {s.base.map(monthTitle).join(", ")}
            {s.partial && `, pro-rated to day ${s.elapsed} except fixed costs`}.
          </p>
        )}
        {s.uncategorised > 0 && <p className="mt-1 text-sm text-muted-foreground">Includes {money(s.uncategorised)} that has no category yet.</p>}
      </Section>

      <Section className="lg:col-span-4" title="Insights">
        <Insights s={s} month={month} today={today} />
      </Section>

      <Section className="lg:col-span-5" title="Where the income went">
        <Income parts={s.parts} income={s.income} spent={s.spent} />
      </Section>

      <Section className="lg:col-span-7" title="Balance" action={balance.days.length ? <span className="text-sm text-muted-foreground tabular-nums">{money(balance.days.at(-1)!.balance)} on {day(balance.days.at(-1)!.day)}</span> : undefined}>
        {balance.days.length > 1 ? (
          <ChartFrame
            note={
              <>
                The scale does not start at zero. Bank accounts only{balance.left > 0 && `; ${balance.left} without a statement for this month left out`}.
              </>
            }
            table={
              <table className="w-full text-sm">
                <caption className="sr-only">Balance per day in {name}</caption>
                <thead>
                  <tr className="text-left text-muted-foreground"><th scope="col" className="py-1 font-medium">Day</th><th scope="col" className="py-1 text-right font-medium">Balance</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {balance.days.map((d) => (
                    <tr key={d.day}><th scope="row" className="py-1 text-left font-normal">{day(d.day)}</th><td className="py-1 text-right tabular-nums">{money(d.balance)}</td></tr>
                  ))}
                </tbody>
              </table>
            }
          >
            <BalanceChart days={balance.days.map((d) => ({ day: d.day, balance: Number(d.balance) }))} label={`Balance per day in ${name}`} />
          </ChartFrame>
        ) : (
          <Empty title="No balance for this month">A reconciled account statement covering {name} is needed.</Empty>
        )}
      </Section>

      <Section className="lg:col-span-12" title="Worth a look" inset="list">
        <RowList>
          {info.uncategorised > 0 && (
            <Row trailing={<Link href="/review" className={buttonClass()}>Sort them</Link>}>
              <p className="font-medium">{info.uncategorised} {info.uncategorised === 1 ? "booking needs" : "bookings need"} a category</p>
              <p className="text-sm text-muted-foreground">In {name}.</p>
            </Row>
          )}
          {s.movers.slice(0, 2).map((g) => {
            const d = against(g.spent, g.usual);
            const up = g.spent > g.usual!;
            return (
              <Row
                key={g.id}
                href={to("/transactions", `category=${g.id}`)}
                trailing={<span className={`shrink-0 text-sm font-medium tabular-nums ${up ? "text-warning-ink" : "text-good-ink"}`}>{/* Against a tiny usual a percentage says nothing: the difference does. */}
                  {d === null || Math.abs(d) > 200 ? `${money(Math.abs(g.spent - g.usual!))} ${up ? "more" : "less"}` : `${Math.abs(d)} % ${up ? "more" : "less"}`}</span>}
              >
                <p className="truncate font-medium">{g.name}</p>
                <p className="text-sm text-muted-foreground">{money(g.spent)}, usual {money(g.usual)}</p>
              </Row>
            );
          })}
          {!info.uncategorised && !s.movers.length && <Row><p className="text-muted-foreground">Nothing stands out.</p></Row>}
        </RowList>
      </Section>
    </div>
  );
}

/** Spent against the usual tick and the income, on one scale from zero. */
function Meter({ spent, usual, income }: { spent: number; usual: number | null; income: number }) {
  const max = Math.max(spent, usual ?? 0, income, 1) * 1.04;
  const pct = (v: number) => `${Math.max(0, (v / max) * 100)}%`;
  return (
    <div className="mt-5">
      <div role="img" aria-label={`Spent ${money(spent)}${usual === null ? "" : `, usual ${money(usual)}`}, income ${money(income)}`} className="relative h-3 rounded-full bg-track">
        <div className="h-full rounded-full bg-signal" style={{ width: pct(spent) }} />
        {usual !== null && <div className="absolute -top-1 h-5 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: pct(usual) }} />}
        {income > 0 && <div className="absolute -top-1 h-5 w-0.5 -translate-x-1/2 bg-muted-foreground/70" style={{ left: pct(income) }} />}
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
        {[
          ["bg-signal size-2.5 rounded-full", "Spent", spent],
          ["bg-foreground h-3 w-0.5", "Usual", usual],
          ["bg-muted-foreground/70 h-3 w-0.5", "Income", income],
        ].map(([mark, label, value]) =>
          value === null ? null : (
            <div key={label} className="flex items-center gap-1.5">
              <span aria-hidden className={mark as string} />
              <dt>{label}</dt>
              <dd className="font-medium text-foreground tabular-nums">{money(value as number)}</dd>
            </div>
          ),
        )}
      </dl>
    </div>
  );
}

const basedOn = (n: number, group?: string) => `Based on ${n} ${n === 1 ? "booking" : "bookings"}${group ? ` in ${group}` : ""}`;

/** Up to three sentences from the numbers, each with what it rests on and a way to check it. */
function Insights({ s, month, today }: { s: ReturnType<typeof monthSummary>; month: string; today: string }) {
  const list: { text: string; proof: string; query: string }[] = [];
  const kept = s.income - s.spent;
  if (s.income > 0) {
    list.push({
      text: kept >= 0 ? `You kept ${money(kept)}, ${Math.round((kept * 100) / s.income)} % of your income.` : `You spent ${money(-kept)} more than came in.`,
      proof: basedOn(s.bookings),
      query: "",
    });
  }
  if (s.largest && s.spent > 0) {
    list.push({ text: `${s.largest.name} was the largest share of spending: ${Math.round((s.largest.spent * 100) / s.spent)} %.`, proof: basedOn(s.largest.n, s.largest.name), query: `category=${s.largest.id}` });
  }
  const second = s.movers[1];
  if (second && second.id !== s.largest?.id) {
    const d = against(second.spent, second.usual);
    list.push({
      text:
        d === null || Math.abs(d) > 200
          ? `${second.name} is ${money(Math.abs(second.spent - second.usual!))} ${second.spent > second.usual! ? "above" : "below"} usual.`
          : `${second.name} is ${Math.abs(d)} % ${second.spent > second.usual! ? "above" : "below"} usual.`,
      proof: basedOn(second.n, second.name),
      query: `category=${second.id}`,
    });
  }
  if (!list.length) return <p className="text-sm text-muted-foreground">Not enough bookings for an insight yet.</p>;
  return (
    <ul className="divide-y divide-border">
      {list.map((i) => (
        <li key={i.text} className="py-2">
          <p className="text-pretty">{i.text}</p>
          <Link href={monthHref("/transactions", i.query, month, today)} className="inline-flex min-h-11 items-center text-sm text-brand-ink">
            {i.proof}
          </Link>
        </li>
      ))}
    </ul>
  );
}

const SHADE = ["text-signal", "text-signal/70", "text-signal/45", "text-foreground/75"];

/** A ring of four parts at most, each also a labelled row. */
function Income({ parts, income, spent }: { parts: ReturnType<typeof monthSummary>["parts"]; income: number; spent: number }) {
  const total = parts.reduce((a, p) => a + p.amount, 0);
  if (income <= 0 || total <= 0) return <Empty title="No income booked">The shares appear once money comes in during this month.</Empty>;
  const R = 46;
  const C = 2 * Math.PI * R;
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((a, p) => a + p.amount, 0) / total);
  const share = (v: number) => Math.round((v * 100) / total);
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row lg:flex-col">
      <svg viewBox="0 0 120 120" role="img" aria-label={parts.map((p) => `${p.name} ${share(p.amount)} %`).join(", ")} className="size-36 shrink-0">
        <g transform="rotate(-90 60 60)">
          {parts.map((p, i) => (
            <circle key={p.id} cx={60} cy={60} r={R} fill="none" stroke="currentColor" strokeWidth={13} strokeDasharray={`${Math.max(0, (p.amount / total) * C - 2)} ${C}`} strokeDashoffset={-starts[i]! * C} className={SHADE[i]} />
          ))}
        </g>
      </svg>
      <div className="w-full min-w-0">
        <ul className="divide-y divide-border text-sm">
          {parts.map((p, i) => (
            <li key={p.id} className="flex min-h-11 items-center gap-2">
              <span aria-hidden className={`size-2.5 shrink-0 rounded-full bg-current ${SHADE[i]}`} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="tabular-nums">{money(p.amount, true)}</span>
              <span className="w-12 text-right text-muted-foreground tabular-nums">{share(p.amount)} %</span>
            </li>
          ))}
        </ul>
        {spent > income && <p className="mt-2 text-sm text-warning-ink">Spending was {money(spent - income)} above income, so the shares are of spending.</p>}
      </div>
    </div>
  );
}
