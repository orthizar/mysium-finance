import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { day, money } from "@/lib/format";
import { choices, type Past } from "@/lib/review";
import { Inbox } from "./inbox";
import { AskSuggestions } from "./suggestions";

export const metadata = { title: "Review" };

interface Row {
  id: string;
  booking_date: string;
  amount: string;
  currency: string;
  amount_chf: string | null;
  text: string;
  counterparty: string | null;
  merchant: string | null;
  category_hint: string | null;
}

export default async function Review() {
  const [{ transactions, total, evaluation }, { categories: cats }, model, past] = await Promise.all([
    backendJson<{ transactions: Row[]; total: number; evaluation: { precision: number | null; threshold: number; applied: number; holdout: number } | null }>("/v1/review"),
    categories(),
    backendJson<{ enabled: boolean; pending: number; destination: string | null; items: { transactionId: string; category: string }[] }>("/v1/suggestions"),
    backendJson<{ transactions: Past[] }>("/v1/transactions?limit=500"),
  ]);
  const suggested = new Map(model.items.map((s) => [s.transactionId, s.category]));
  const groups = cats.filter((c) => !c.parent);
  const options = cats.filter((c) => c.parent);
  const names = new Map(options.map((c) => [c.id, c.name]));
  const allowed = new Set(names.keys());
  const bookings = transactions.map((t) => ({
    id: t.id,
    title: t.counterparty || t.text,
    sub: [day(t.booking_date), t.text, t.category_hint, t.currency === "CHF" ? "" : t.amount_chf === null ? "no rate" : `≈ ${money(t.amount_chf)}`].filter(Boolean).join(" · "),
    value: money(t.amount, false, t.currency),
    moneyIn: Number(t.amount) > 0,
    merchant: t.merchant,
    suggested: suggested.get(t.id),
    choices: choices(t.amount, past.transactions, allowed, suggested.get(t.id)).map((id) => ({ id, name: names.get(id)! })),
  }));
  return (
    <Page className="max-w-2xl">
      <PageHeader title="To categorise" />
      {total === 0 ? (
        <Section>
          <Empty title="Everything is categorised.">New bookings that no rule fits appear here.</Empty>
        </Section>
      ) : (
        <>
          <Inbox bookings={bookings} total={total} options={options} groups={groups} />
          <p className="text-sm text-muted-foreground">
            Choosing with <em>Always for …</em> creates a rule and re-sorts the rest.
            {evaluation?.precision != null &&
              ` Automatic suggestions are applied above ${Math.round(evaluation.threshold * 100)} % confidence; on held-out bookings they were right ${Math.round(evaluation.precision * 100)} % of the time (${evaluation.applied} of ${evaluation.holdout} applied).`}
          </p>
          {model.enabled && <AskSuggestions destination={model.destination ?? ""} pending={model.pending} />}
        </>
      )}
    </Page>
  );
}
