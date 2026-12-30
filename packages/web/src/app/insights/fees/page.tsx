import Link from "next/link";
import { PrivateBadge } from "@/components/private-badge";
import { ChartFrame } from "@/components/ui/chart-frame";
import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { Row, RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { backendJson } from "@/lib/api";
import { byDepot, byYear, feeKind, type FeeLedger } from "@/lib/fees";
import { day, money } from "@/lib/format";
import { AssignDepot } from "./assign";

export const metadata = { title: "Investment fees" };

export default async function Fees() {
  const { fees, items, depots, sharedDepots, unconverted } = await backendJson<FeeLedger>("/v1/fees");
  const years = byYear(fees);
  const max = Math.max(...years.map((y) => Number(y.total)), 1);
  return (
    <Page>
      <PageHeader title="Investment fees" />
      <p className="text-sm text-muted-foreground">
        Commissions and custody fees read from fund documents and crypto exports, in francs. The money is already part of your bookings, so these are not added to spending.
      </p>
      {!items.length ? (
        <Section>
          <Empty title="No fees yet">They appear after you upload fund documents or a crypto export.</Empty>
        </Section>
      ) : (
        <>
          {unconverted.length > 0 && (
            <p className="text-sm text-warning-ink tabular-nums">
              Not in the totals, for lack of a rate: {unconverted.map((u) => `${money(u.amount, false, u.currency)} (${u.count} ${u.count === 1 ? "fee" : "fees"})`).join(", ")}.{" "}
              <Link href="/settings/rates" className="inline-flex min-h-11 items-center text-brand-ink underline">
                Add a rate
              </Link>
            </p>
          )}
          <Section title="Per year">
            <ChartFrame
              table={
                <table className="w-full text-right text-xs tabular-nums sm:text-sm">
                  <caption className="sr-only">Fees per year, in CHF</caption>
                  <thead className="text-muted-foreground">
                    <tr>
                      <th scope="col" className="py-2 text-left font-medium">Year</th>
                      <th scope="col" className="pl-2 font-medium">Commission</th>
                      <th scope="col" className="pl-2 font-medium">Custody</th>
                      <th scope="col" className="pl-2 font-medium">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {years.map((y) => (
                      <tr key={y.year} className="border-t border-border">
                        <th scope="row" className="py-2 text-left font-normal">{y.year}</th>
                        <td className="pl-2">{money(y.commission)}</td>
                        <td className="pl-2">{money(y.custody)}</td>
                        <td className="pl-2 font-medium">{money(y.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              }
            >
              <ul className="space-y-2">
                {years.map((y) => (
                  <li key={y.year} className="flex items-center gap-3 text-sm tabular-nums">
                    <span className="w-10">{y.year}</span>
                    <svg aria-hidden height={8} className="min-w-0 flex-1 overflow-hidden rounded-full">
                      <rect width="100%" height={8} className="fill-track" />
                      <rect width={`${Math.max(0, (Number(y.total) / max) * 100)}%`} height={8} rx={4} className="fill-chart-1" />
                    </svg>
                    <span className="shrink-0">{money(y.total)}</span>
                  </li>
                ))}
              </ul>
            </ChartFrame>
          </Section>

          <Section title="Per depot" inset="list">
            <RowList>
              {byDepot(items).map((d) => (
                <Row key={d.depot ?? ""} trailing={<span className="shrink-0 tabular-nums">{money(d.total)}</span>}>
                  <span className="break-all">{d.depot ?? "No depot number"}</span>
                </Row>
              ))}
            </RowList>
          </Section>

          <Section title="All fees" inset="list">
            <p className="text-sm text-muted-foreground">Where a document prints no depot number, you can choose one.</p>
            <ul className="divide-y divide-border">
              {items.map((f) => {
                const context = `${feeKind(f.kind)} of ${money(f.amount, false, f.currency)} on ${day(f.date)}`;
                return (
                  <li key={f.id} className="space-y-2 py-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                        {feeKind(f.kind)}
                        {f.private && <PrivateBadge />}
                      </span>
                      <span className={`shrink-0 tabular-nums ${f.countedUnder !== null ? "text-muted-foreground line-through" : ""}`}>
                        {money(f.amount, false, f.currency)}
                        {f.currency !== "CHF" && (
                          <span className={`block text-right text-xs ${f.amountChf === null ? "text-warning-ink" : "text-muted-foreground"}`}>
                            {f.amountChf === null ? "no rate" : `≈ ${money(f.amountChf)} converted`}
                          </span>
                        )}
                      </span>
                    </div>
                    <p className="break-all text-xs text-muted-foreground">
                      {day(f.date)}
                      {f.isin && ` · ${f.isin.replace(/^crypto:/, "")}`}
                      {f.depot !== null && ` · Depot ${f.depot}`}
                      {f.assigned !== null && " · depot chosen by hand"}
                    </p>
                    {f.countedUnder !== null && (
                      <p className="text-sm text-warning-ink">
                        Not counted: you assigned it to depot {f.countedUnder}, which already has this fee. If it is a second fee, choose another depot or none.
                      </p>
                    )}
                    {f.possibleDuplicate !== null && (
                      <p className="text-sm text-warning-ink">
                        Possible duplicate of a fee in depot {f.possibleDuplicate}. It is counted. If it is the same fee, choose that depot.
                      </p>
                    )}
                    {f.account === null && (
                      <AssignDepot key={f.assigned ?? ""} id={f.id} assigned={f.assigned && f.depot} depots={f.private ? depots : sharedDepots} shared={!f.private} context={context} />
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>
        </>
      )}
    </Page>
  );
}
