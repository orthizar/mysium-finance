import Link from "next/link";
import { Page, PageHeader } from "@/components/ui/page";
import { Row, RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { backendJson } from "@/lib/api";
import { day } from "@/lib/format";
import { problemText } from "@/lib/jobs";
import { Rates, type ManualRate } from "./rates";

export const metadata = { title: "Exchange rates" };

interface Synced {
  currency: string;
  date: string;
  rate: string;
  publishedOn: string;
  provider: string;
}

export default async function ExchangeRates() {
  const { rates, synced, sync } = await backendJson<{ rates: ManualRate[]; synced: Synced[]; sync: { enabled: boolean; problem: string | null } }>("/v1/fx/rates");
  return (
    <Page className="max-w-2xl">
      <PageHeader
        title="Exchange rates"
        above={
          <Link href="/settings" className="inline-flex min-h-11 items-center text-sm text-brand-ink">
            ← Settings
          </Link>
        }
      />
      <p className="text-sm text-muted-foreground">
        Figures in francs are worked out with the rate of each booking’s day, or the last one of the ten days before. Without one the booking is left out of them and named beside them.
      </p>

      <Section title="Fetched daily" inset="list">
        {!sync.enabled && <p className="pb-2 text-sm text-muted-foreground">Fetching is switched off on this server. Rates fetched before and rates entered here still apply.</p>}
        {sync.problem && (
          <p role="status" className="mb-2 rounded-lg bg-warning/15 p-3 text-sm">
            The last fetch failed. {problemText(sync.problem)}
          </p>
        )}
        {synced.length ? (
          <RowList>
            {synced.map((s) => (
              <Row key={s.currency} trailing={<span className="shrink-0 tabular-nums">CHF {s.rate}</span>}>
                <p className="font-medium">1 {s.currency}</p>
                <p className="text-sm text-muted-foreground">
                  Up to {day(s.date)} · {s.provider}, published {day(s.publishedOn)}
                </p>
              </Row>
            ))}
          </RowList>
        ) : (
          <p className="pb-4 text-sm text-muted-foreground">Nothing fetched yet. Rates are fetched once there is money in another currency than CHF.</p>
        )}
      </Section>

      <Rates rates={rates} />
    </Page>
  );
}
