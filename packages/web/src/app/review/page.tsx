import { CategoryPicker } from "@/components/category-picker";
import { backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { day, money } from "@/lib/format";
import { AskSuggestions, UseSuggestion } from "./suggestions";

export const metadata = { title: "Review" };

interface Row {
  id: string;
  booking_date: string;
  amount: string;
  text: string;
  counterparty: string | null;
  merchant: string | null;
  category_hint: string | null;
}

export default async function Review() {
  const [{ transactions, total, evaluation }, { categories: cats }, model] = await Promise.all([
    backendJson<{ transactions: Row[]; total: number; evaluation: { precision: number | null; threshold: number; applied: number; holdout: number } | null }>("/v1/review"),
    categories(),
    backendJson<{ enabled: boolean; pending: number; destination: string | null; items: { transactionId: string; category: string }[] }>("/v1/suggestions"),
  ]);
  const suggested = new Map(model.items.map((s) => [s.transactionId, cats.find((c) => c.id === s.category)]));
  const groups = cats.filter((c) => !c.parent);
  const options = cats.filter((c) => c.parent);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">To categorise</h1>
      <p className="text-muted-foreground">
        {total === 0 ? "Everything is categorised." : `${total} bookings could not be categorised automatically.`}{" "}
        Choosing a category with <em>Always for …</em> creates a rule and re-sorts the rest.
      </p>
      {evaluation?.precision != null && (
        <p className="text-xs text-muted-foreground">
          Automatic suggestions are applied above {Math.round(evaluation.threshold * 100)} % confidence; on held-out bookings they were right{" "}
          {Math.round(evaluation.precision * 100)} % of the time ({evaluation.applied} of {evaluation.holdout} applied).
        </p>
      )}
      {model.enabled && total > 0 && <AskSuggestions destination={model.destination ?? ""} pending={model.pending} />}
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {transactions.map((t) => (
          <li key={t.id} className="space-y-2 px-4 py-3">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{t.counterparty || t.text}</p>
                <p className="truncate text-xs text-muted-foreground">{day(t.booking_date)} · {t.text}{t.category_hint ? ` · ${t.category_hint}` : ""}</p>
              </div>
              <span className={`shrink-0 tabular-nums ${Number(t.amount) > 0 ? "text-good-ink" : ""}`}>{money(t.amount)}</span>
            </div>
            {suggested.get(t.id) && <UseSuggestion txnId={t.id} category={suggested.get(t.id)!.id} name={suggested.get(t.id)!.name} />}
            <CategoryPicker txnId={t.id} value={null} options={options} groups={groups} merchant={t.merchant} />
          </li>
        ))}
      </ul>
    </div>
  );
}
