import { Section } from "@/components/ui/section";
import { day, money } from "@/lib/format";

export interface Trade {
  id: string;
  date: string;
  kind: string;
  isin: string | null;
  units: string | null;
  price: string | null;
  currency: string;
  total: string;
  commission: string;
  total_chf: string | null;
}

/** A crypto export's buys and sells: each in its own currency, the franc value at the day's rate beside it. */
export function Trades({ trades }: { trades: Trade[] }) {
  return (
    <Section title={`Trades (${trades.length})`} inset="list">
      <ul className="divide-y divide-border">
        {trades.map((t) => (
          <li key={t.id} className="space-y-1 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="min-w-0 font-medium break-words">
                {t.kind === "sell" ? "Sold" : "Bought"} {t.units} {t.isin?.replace(/^crypto:/, "")}
              </span>
              <span className="ml-auto text-right tabular-nums">
                {money(t.total, false, t.currency)}
                {t.currency !== "CHF" && (
                  <span className={`block text-xs ${t.total_chf === null ? "text-warning-ink" : "text-muted-foreground"}`}>
                    {t.total_chf === null ? "no rate, not converted" : `≈ ${money(t.total_chf)} converted`}
                  </span>
                )}
              </span>
            </div>
            <p className="text-xs break-all text-muted-foreground">
              {day(t.date)} · price {t.currency} {t.price}
              {Number(t.commission) > 0 && ` · fee ${money(t.commission, false, t.currency)}`}
            </p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
