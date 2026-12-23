import Link from "next/link";
import { day, money } from "@/lib/format";
import { isPrivate } from "@/lib/household";
import { PrivateBadge } from "@/components/private-badge";

export interface Txn {
  id: string;
  booking_date: string;
  amount: string;
  text: string;
  counterparty: string | null;
  category_hint: string | null;
  account_kind?: string;
  category_id?: string | null;
  /** Additive: only its owner can see it. Missing means shared. */
  private?: boolean;
}

export function TxnRow({ t, category }: { t: Txn; category?: string }) {
  const amount = Number(t.amount);
  return (
    <li>
      <Link href={`/transactions/${t.id}`} className="-mx-4 flex items-center gap-3 px-4 py-3 hover:bg-muted">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{t.counterparty || t.text}</p>
        <p className="truncate text-xs text-muted-foreground">
          {day(t.booking_date)}
          {category ? ` · ${category}` : t.category_hint ? ` · ${t.category_hint}` : ""}
          {t.account_kind === "card" ? " · Card" : ""}
        </p>
      </div>
      {isPrivate(t) && <PrivateBadge />}
      <span className={`shrink-0 tabular-nums ${amount > 0 ? "text-good-ink" : ""}`}>{money(amount)}</span>
      </Link>
    </li>
  );
}
