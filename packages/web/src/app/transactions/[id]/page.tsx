import Link from "next/link";
import { notFound } from "next/navigation";
import { CategoryPicker } from "@/components/category-picker";
import { backend } from "@/lib/api";
import { categories } from "@/lib/categories";
import { day, money } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import { PrivateBadge } from "@/components/private-badge";
import { Reimburse } from "./reimburse";

export const metadata = { title: "Transaction" };

const SOURCE: Record<string, string> = {
  user: "set by you",
  rule: "your rule",
  seed: "built-in rule",
  transfer: "transfer between your accounts",
  model: "suggested automatically",
  llm: "suggested by the language model",
};

interface Mini { id: string; booking_date: string; amount: string; counterparty: string | null }

export default async function Transaction({ params }: { params: Promise<{ id: string }> }) {
  const r = await backend(`/v1/transactions/${encodeURIComponent((await params).id)}`);
  if (r.status === 404) notFound();
  const { transaction: t, linked, candidates, receipt } = (await r.json()) as {
    transaction: Record<string, any>;
    linked: Mini[];
    candidates: Mini[];
    receipt?: { fileId: string; items: { name: string; amount: number; categoryId: string | null }[] };
  };
  const { categories: cats, label } = await categories();
  const amount = Number(t.amount);
  const back = linked.reduce((a, l) => a + Number(l.amount), 0);
  return (
    <div className="space-y-5">
      <Link href="/transactions" className="inline-flex min-h-11 items-center text-sm text-brand-ink">← Transactions</Link>
      <div>
        <p className="text-sm text-muted-foreground">{day(t.booking_date)} · {t.account_kind === "card" ? "Card" : "Account"}</p>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold">{t.counterparty || t.text}</h1>
          {isPrivate(t) && <PrivateBadge />}
        </div>
        <p className={`mt-1 text-2xl font-semibold tabular-nums ${amount > 0 ? "text-good-ink" : ""}`}>{money(amount)}</p>
        {back > 0 && <p className="text-sm text-muted-foreground">Your share after paybacks: {money(amount + back)}</p>}
      </div>
      <section className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">Category</h2>
        <CategoryPicker txnId={t.id} value={t.category_id} options={cats.filter((c) => c.parent)} groups={cats.filter((c) => !c.parent)} merchant={t.merchant} />
        {t.category_source && (
          <p className="text-xs text-muted-foreground">
            {SOURCE[t.category_source] ?? t.category_source}
            {t.category_source === "model" && t.category_confidence ? ` (${Math.round(t.category_confidence * 100)} % sure)` : ""}
          </p>
        )}
      </section>
      {receipt && (
        <section className="rounded-xl border border-border bg-card p-4 text-sm">
          <h2 className="font-medium">Split by receipt</h2>
          <p className="mb-2 text-muted-foreground">Spending counts these lines under their categories.</p>
          <ul className="space-y-1">
            {receipt.items.map((i, n) => (
              <li key={n} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{i.name} <span className="text-muted-foreground">· {label(i.categoryId ?? t.category_id)}</span></span>
                <span className="shrink-0 tabular-nums">{money(i.amount)}</span>
              </li>
            ))}
          </ul>
          <Link href={`/documents/${receipt.fileId}`} className="inline-flex min-h-11 items-center text-brand-ink">Show the receipt</Link>
        </section>
      )}
      {amount < 0 && <Reimburse id={t.id} linked={linked} candidates={candidates} />}
      <section className="rounded-xl border border-border bg-card p-4 text-sm">
        <h2 className="mb-2 font-medium">From the statement</h2>
        <p>{t.text}</p>
        {(t.details as string[]).map((d, i) => <p key={i} className="text-muted-foreground">{d}</p>)}
        {t.category_hint && <p className="mt-2 text-muted-foreground">Card category: {t.category_hint}</p>}
        <Link href={`/documents/${t.file_id}`} className="mt-1 inline-flex min-h-11 items-center text-brand-ink">Show in the document</Link>
      </section>
    </div>
  );
}
