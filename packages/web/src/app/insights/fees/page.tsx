import { PrivateBadge } from "@/components/private-badge";
import { backendJson } from "@/lib/api";
import { byDepot, byYear, feeKind, type FeeLedger } from "@/lib/fees";
import { day, money } from "@/lib/format";
import { AssignDepot } from "./assign";

export const metadata = { title: "Investment fees" };

export default async function Fees() {
  const { fees, items, depots, sharedDepots } = await backendJson<FeeLedger>("/v1/fees");
  const years = byYear(fees);
  const max = Math.max(...years.map((y) => Number(y.total)), 1);
  const card = "rounded-xl border border-border bg-card p-4";
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Investment fees</h1>
      <p className="text-sm text-muted-foreground">
        Commissions and custody fees read from fund documents. The money is already part of your bookings, so these are not added to spending. Crypto fees are not included.
      </p>
      {!items.length ? (
        <p className={`${card} text-sm text-muted-foreground`}>No fees yet. They appear after you upload fund documents.</p>
      ) : (
        <>
          <section className={card}>
            <h2 className="font-medium">Per year</h2>
            {/* The bars repeat the "Total" column of the table below. */}
            <div aria-hidden className="mt-3 space-y-2">
              {years.map((y) => (
                <div key={y.year} className="flex items-center gap-2 text-sm">
                  <span className="w-10 tabular-nums">{y.year}</span>
                  <div className="h-2 flex-1 rounded-full bg-track">
                    <div className="h-full rounded-full bg-chart-1" style={{ width: `${(Number(y.total) / max) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-right text-xs tabular-nums sm:text-sm">
                <caption className="sr-only">Fees per year, in CHF</caption>
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className="text-left font-normal">Year</th>
                    <th scope="col" className="pl-2 font-normal">Commission</th>
                    <th scope="col" className="pl-2 font-normal">Custody</th>
                    <th scope="col" className="pl-2 font-normal">Total</th>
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
            </div>
          </section>

          <section className={card}>
            <h2 className="font-medium">Per depot</h2>
            <ul className="mt-2 space-y-1 text-sm">
              {byDepot(items).map((d) => (
                <li key={d.depot ?? ""} className="flex justify-between gap-2">
                  <span className="min-w-0 break-all">{d.depot ?? "No depot number"}</span>
                  <span className="shrink-0 tabular-nums">{money(d.total)}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-border bg-card px-4">
            <h2 className="pt-4 font-medium">All fees</h2>
            <p className="text-sm text-muted-foreground">Where a document prints no depot number, you can choose one.</p>
            <ul className="divide-y divide-border">
              {items.map((f) => {
                const context = `${feeKind(f.kind)} of ${money(f.amount)} on ${day(f.date)}`;
                return (
                  <li key={f.id} className="space-y-2 py-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                        {feeKind(f.kind)}
                        {f.private && <PrivateBadge />}
                      </span>
                      <span className={`shrink-0 tabular-nums ${f.countedUnder !== null ? "text-muted-foreground line-through" : ""}`}>{money(f.amount)}</span>
                    </div>
                    <p className="break-all text-xs text-muted-foreground">
                      {day(f.date)}
                      {f.isin && ` · ${f.isin}`}
                      {f.depot !== null && ` · Depot ${f.depot}`}
                      {f.assigned !== null && " · depot chosen by hand"}
                    </p>
                    {f.countedUnder !== null && (
                      <p className="text-xs text-warning">
                        Not counted: you assigned it to depot {f.countedUnder}, which already has this fee. If it is a second fee, choose another depot or none.
                      </p>
                    )}
                    {f.possibleDuplicate !== null && (
                      <p className="text-xs text-warning">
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
          </section>
        </>
      )}
    </div>
  );
}
