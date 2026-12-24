import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { PeriodControl } from "@/components/ui/period-control";
import { Section } from "@/components/ui/section";
import { backendJson } from "@/lib/api";
import { apiQuery, parseView, type BookingsPage } from "@/lib/bookings";
import { categories } from "@/lib/categories";
import { monthTitle, resolveMonth, todayZurich } from "@/lib/period";
import { BookingsTable } from "./table";

export const metadata = { title: "Transactions" };

export default async function Transactions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const params = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : [v].flat().map((x): [string, string] => [k, x]))));
  const today = todayZurich();
  const month = resolveMonth(sp.m, today);
  const view = parseView(params);
  const [data, { months }, { categories: cats }, { cards }] = await Promise.all([
    backendJson<BookingsPage>(`/v1/bookings?${apiQuery(view, month)}`),
    backendJson<{ months: { month: string; uncategorised: number }[] }>("/v1/bookings/months"),
    categories(),
    backendJson<{ cards: { waiting: number }[] }>("/v1/events/cards"),
  ]);
  const open = months.reduce((a, m) => a + m.uncategorised, 0);
  const waiting = cards.reduce((a, c) => a + c.waiting, 0);
  return (
    <Page>
      <PageHeader title="Transactions">
        {months.length > 0 && !view.all && <PeriodControl month={month} today={today} first={months[0]!.month} marked={months.filter((m) => m.uncategorised).map((m) => m.month)} />}
      </PageHeader>
      {waiting > 0 && (
        <Link href="/settings#cards" className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
          {waiting} {waiting === 1 ? "payment from your phone waits" : "payments from your phone wait"} for a card&rsquo;s account
        </Link>
      )}
      {months.length ? (
        <>
          {open > 0 && (
            <Link href="/review" className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
              {open} {open === 1 ? "booking" : "bookings"} to categorise
            </Link>
          )}
          <BookingsTable data={data} view={view} month={month} title={view.all ? "All time" : monthTitle(month)} categories={cats} />
        </>
      ) : (
        <Section>
          <Empty title="No bookings yet" action={<Link href="/upload" className={buttonClass({ variant: "primary" })}>Upload documents</Link>}>
            Upload a bank statement or card bill to begin.
          </Empty>
        </Section>
      )}
    </Page>
  );
}
