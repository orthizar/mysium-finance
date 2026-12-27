import Link from "next/link";
import { notFound } from "next/navigation";
import { ViewTransition } from "react";
import { Page, PageHeader } from "@/components/ui/page";
import { Row, RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { Stat, Stats } from "@/components/ui/stat";
import { backend, backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";
import { day, inCurrency } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import { monthHref, todayZurich } from "@/lib/period";
import { PrivateBadge } from "@/components/private-badge";
import { CategoryRow } from "./category";
import { Reimburse } from "./reimburse";
import { Sources } from "./sources";
import type { SourceRow } from "@/lib/sources";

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
  const { transaction: t, linked, candidates, receipt, sources, merge } = (await r.json()) as {
    transaction: Record<string, any>;
    linked: Mini[];
    candidates: Mini[];
    sources: SourceRow[];
    merge: (Mini & { text: string; currency: string })[];
    receipt?: { fileId: string; items: { name: string; amount: number; categoryId: string | null }[] };
  };
  const { categories: cats, label } = await categories();
  const open = !t.category_id || t.category_id === "other.uncategorised";
  // The model's answer for a booking still without a category, when the operator has enabled that.
  const model = open ? await backendJson<{ items: { transactionId: string; category: string }[] }>("/v1/suggestions") : undefined;
  const amount = Number(t.amount);
  const back = linked.reduce((a, l) => a + Number(l.amount), 0);
  const month = String(t.booking_date).slice(0, 7);
  return (
    <Page className="mx-auto max-w-2xl">
      <PageHeader
        title={
          <ViewTransition name={`booking-${t.id}`} share="morph" default="none">
            <span className="inline-block max-w-full break-words">{t.counterparty || t.text}</span>
          </ViewTransition>
        }
        above={
          <Link href={monthHref("/transactions", "", month, todayZurich())} className="inline-flex min-h-11 items-center text-sm text-brand-ink">
            ← Transactions
          </Link>
        }
      >
        {isPrivate(t) && <PrivateBadge />}
      </PageHeader>

      <Section>
        <Stats className="grid-cols-2">
          <Stat size="hero" className="col-span-2" label="Amount" value={<span className={amount > 0 ? "text-good-ink" : ""}>{inCurrency(amount, t.currency)}</span>} hint={back > 0 ? `Your share after paybacks: ${inCurrency(amount + back, t.currency)}` : undefined} />
          <Stat label="Date" value={day(t.booking_date)} />
          <Stat label="Paid with" value={t.account_kind === "card" ? "Card" : "Account"} />
        </Stats>
        <div className="mt-4 space-y-2 border-t border-border pt-4">
          <CategoryRow txnId={t.id} value={t.category_id} categories={cats} merchant={t.merchant} suggested={model?.items.find((s) => s.transactionId === t.id)?.category} />
          {t.category_source && (
            <p className="text-sm text-muted-foreground first-letter:uppercase">
              {SOURCE[t.category_source] ?? t.category_source}
              {t.category_source === "model" && t.category_confidence ? ` (${Math.round(t.category_confidence * 100)} % sure)` : ""}
            </p>
          )}
        </div>
      </Section>

      {(t.unconfirmed || sources.length > 1) && <Sources booking={{ id: t.id, amount: t.amount, currency: t.currency, date: t.booking_date }} sources={sources} merge={merge} held={t.held} unconfirmed={t.unconfirmed} />}

      {amount < 0 && !t.held && <Reimburse id={t.id} linked={linked} candidates={candidates} />}

      {receipt && (
        <Section title="Split by receipt" inset="list">
          <p className="text-sm text-muted-foreground">Spending counts these lines under their categories.</p>
          <RowList>
            {receipt.items.map((i, n) => (
              <Row key={n} trailing={<span className="shrink-0 tabular-nums">{inCurrency(i.amount, t.currency)}</span>}>
                <p className="truncate">{i.name}</p>
                <p className="text-sm text-muted-foreground">{label(i.categoryId ?? t.category_id)}</p>
              </Row>
            ))}
          </RowList>
          <Link href={`/documents/${receipt.fileId}`} className="inline-flex min-h-11 items-center text-sm text-brand-ink">Show the receipt</Link>
        </Section>
      )}

      {!t.unconfirmed && (
      <Section title="From the statement">
        <p className="break-words">{t.text}</p>
        {(t.details as string[]).map((d, i) => <p key={i} className="text-sm break-words text-muted-foreground">{d}</p>)}
        {t.category_hint && <p className="mt-2 text-sm text-muted-foreground">Card category: {t.category_hint}</p>}
        <Link href={`/documents/${t.file_id}`} className="inline-flex min-h-11 items-center text-sm text-brand-ink">Show in the document</Link>
      </Section>
      )}
    </Page>
  );
}
