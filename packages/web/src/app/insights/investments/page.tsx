import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { backend } from "@/lib/api";
import { day, money } from "@/lib/format";
import { DeleteCoin, DeletePrice, PriceForms } from "./forms";

export const metadata = { title: "Investments" };

interface Position { instrument: string; name: string; account: string | null; units: string; statement_date: string; value: string | null; price: string | null; currency: string; date: string; source: string; stale: boolean }
interface Coin { instrument: string; price: string | null; date: string | null; source: string | null; fetched_at: string | null; error: string | null; stale: boolean }
interface Prices { crypto_source: "off" | "kraken"; total: string; incomplete: boolean; unpriced?: boolean; stale: boolean; positions: Position[]; coins: Coin[] }

const entered = (source: string | null) => source === "manual" || source === "csv";
const SOURCE: Record<string, string> = { statement: "statement", manual: "entered by hand", csv: "CSV import", kraken: "Kraken" };
const time = (iso: string) => new Date(iso).toLocaleString("de-CH", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Zurich" });

const Stale = () => <span className="inline-flex shrink-0 items-center rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-ink">Stale price</span>;

async function load(): Promise<Prices | null> {
  try {
    const r = await backend("/v1/prices");
    return r.ok ? ((await r.json()) as Prices) : null;
  } catch {
    return null;
  }
}

export default async function Investments() {
  const data = await load();
  return (
    <Page>
      <PageHeader title="Investments" />
      {!data ? (
        <Section>
          <p role="alert" className="text-sm">
            Prices could not be loaded. Reload the page in a moment.
          </p>
        </Section>
      ) : (
        <>
          <Section title="Holdings">
            <p className="text-sm text-muted-foreground">
              Units come from your latest holdings statement or all-time crypto export. Fund prices come only from statements, manual entry and CSV import.
            </p>
            {data.positions.length === 0 ? (
              <Empty title="No holdings yet">Upload a depot, portfolio or crypto statement, or an all-time crypto export.</Empty>
            ) : (
              <>
                <p className="mt-2 text-2xl font-semibold tabular-nums">{money(data.total)}</p>
                {data.unpriced && <p className="text-sm text-warning-ink">The total leaves out coins without a price. Follow the coin or enter a price below.</p>}
                {data.stale && <p className="text-sm">The total includes stale prices.</p>}
                {data.incomplete && (
                  <p role="alert" className="text-sm text-critical-ink">
                    The total leaves out positions whose value is too large to show. Check their price.
                  </p>
                )}
                <ul className="mt-2 divide-y divide-border">
                  {data.positions.map((p) => (
                    <li key={`${p.instrument} ${p.account}`} className="space-y-1 py-3">
                      <p className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="min-w-0 break-words font-medium">{p.name}</span>
                        <span className="tabular-nums">{p.value === null ? "no value" : money(p.value)}</span>
                      </p>
                      <p className="break-all text-xs text-muted-foreground">
                        {p.instrument.replace(/^(isin|crypto|crypto-value):/, "")}
                        {p.account && ` · depot ${p.account}`} · {p.units} units as of {day(p.statement_date)}
                      </p>
                      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {p.price === null ? "No price yet" : `Price ${p.currency} ${p.price}, ${SOURCE[p.source] ?? p.source}, ${day(p.date)}`}
                        {p.stale && <Stale />}
                      </p>
                      {entered(p.source) && <DeletePrice instrument={p.instrument} date={p.date} />}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>

          <Section title="Crypto prices">
            <p className="text-sm text-muted-foreground">
              {data.crypto_source === "kraken"
                ? "Fetched from Kraken every 15 minutes. All CHF pairs are requested, so Kraken does not learn which coins you follow."
                : "Automatic crypto prices are off. The operator can switch them on with FINANCE_PRICES_CRYPTO=kraken."}
            </p>
            {data.coins.length > 0 && (
              <ul className="mt-2 divide-y divide-border">
                {data.coins.map((coin) => (
                  <li key={coin.instrument} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                    <div className="min-w-0 flex-1 basis-48 space-y-1">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {coin.instrument.slice("crypto:".length)}
                        <span className="tabular-nums">{coin.price ? `CHF ${coin.price}` : "no price yet"}</span>
                        {coin.stale && <Stale />}
                      </p>
                      {coin.source && coin.date && (
                        <p className="text-xs text-muted-foreground">
                          {SOURCE[coin.source] ?? coin.source}, {coin.source === "kraken" && coin.fetched_at ? time(coin.fetched_at) : day(coin.date)}
                        </p>
                      )}
                      {coin.error && data.crypto_source === "kraken" && <p className="text-sm text-critical-ink">Last update failed: {coin.error}</p>}
                    </div>
                    {entered(coin.source) && coin.date && <DeletePrice instrument={coin.instrument} date={coin.date} />}
                    <DeleteCoin coin={coin.instrument.slice("crypto:".length)} />
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <PriceForms />
        </>
      )}
    </Page>
  );
}
