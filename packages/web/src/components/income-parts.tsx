import { Section } from "@/components/ui/section";
import { money } from "@/lib/format";

/** One hue in steps; the table beside the ring names every part, so colour never carries it alone. */
const SHADES = ["opacity-100", "opacity-70", "opacity-45", "opacity-25"];
const R = 46;
const C = 2 * Math.PI * R;

type Part = { label: string; amount: number };

/** Where the income went: a ring of at most four parts and the same numbers as a table. */
export function IncomeParts({ income, spending, parts, total, rate, refunds, over, className }: { className?: string; income: number; spending: number; parts: Part[]; total: number; rate: number | null; refunds: Part[]; over: boolean }) {
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((a, p) => a + p.amount, 0) / total);
  return (
    <Section className={className} title={over ? "Where the money went" : "Where the income went"}>
      {!total ? (
        <p className="py-4 text-sm text-muted-foreground">No income or spending this month.</p>
      ) : (
        <div className="flex flex-col items-center gap-4 sm:flex-row">
          <svg viewBox="0 0 120 120" width={148} height={148} className="shrink-0" role="img" aria-label={parts.map((p) => `${p.label} ${Math.round((p.amount * 100) / total)} %`).join(", ")}>
            <g transform="rotate(-90 60 60)" fill="none" strokeWidth={14} className="stroke-chart-1">
              {parts.map((p, i) => (
                <circle key={p.label} cx={60} cy={60} r={R} className={`draw-seg ${SHADES[i]}`} style={{ animationDelay: `${i * 120}ms` }} strokeDasharray={`${Math.max(0.5, (p.amount / total) * C - 2)} ${C}`} strokeDashoffset={-starts[i]! * C} />
              ))}
            </g>
            {rate !== null && !over && !refunds.length && (
              <g textAnchor="middle">
                <text x={60} y={60} className="fill-foreground text-base font-semibold">{`${rate} %`}</text>
                <text x={60} y={76} className="fill-muted-foreground text-[11px]">
                  saved
                </text>
              </g>
            )}
          </svg>
          <table className="w-full min-w-0 text-sm">
            <caption className="sr-only">Parts of {over ? "spending" : "income"}</caption>
            <tbody>
              {parts.map((p, i) => (
                <tr key={p.label} className="border-b border-border last:border-0">
                  <th scope="row" className="py-2 text-left font-normal">
                    {/* The dot stays beside its name when the name has to wrap. */}
                    <span className="flex items-center gap-2">
                      <span aria-hidden className={`size-2 shrink-0 rounded-full bg-chart-1 ${SHADES[i]}`} />
                      {p.label}
                    </span>
                  </th>
                  <td className="py-2 pl-2 text-right whitespace-nowrap tabular-nums">{money(p.amount, true)}</td>
                  <td className="w-12 py-2 pl-2 text-right whitespace-nowrap text-muted-foreground tabular-nums">{Math.round((p.amount * 100) / total)} %</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > 0 && (
        <p className="mt-2 text-sm text-muted-foreground">
          {income === 0
            ? "No income this month, so the parts are shares of the spending."
            : over
              ? `${spending > income ? `Spending was ${money(spending - income)} more than the income` : "Spending before refunds was more than the income"}, so the parts are shares of the spending.`
              : `Of ${money(income)} income.`}{" "}
          {refunds.map((r) => `${r.label} got ${money(r.amount)} more back in refunds than was spent; that is not in the parts above. `)}
          Fixed costs are rent, energy, health insurance, phone and internet, and other insurance.
        </p>
      )}
    </Section>
  );
}
