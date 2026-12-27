import Link from "next/link";
import { money } from "@/lib/format";
import { accountName } from "@/lib/household";

export interface OwnBalance {
  id: string;
  number: string;
  name: string | null;
  currency: string;
  balance: string;
  /** Null without a rate: it is not in the total. */
  chf: string | null;
}

/**
 * Under a franc total of balances, when not every account is in francs: what each one holds in its
 * own currency, and which are not in the total.
 */
export function AccountBalances({ accounts, unrated = accounts.filter((a) => a.chf === null) }: { accounts: OwnBalance[]; unrated?: OwnBalance[] }) {
  if (accounts.every((a) => a.currency === "CHF")) return null;
  return (
    <div className="mt-3 border-t border-border pt-2 text-sm">
      <ul className="divide-y divide-border" aria-label="Balance per account">
        {accounts.map((a) => (
          <li key={a.id} className="flex items-baseline justify-between gap-3 py-2">
            <span className="min-w-0 break-words">{accountName({ ...a, kind: "account" })}</span>
            <span className="shrink-0 text-right tabular-nums">
              {money(a.balance, false, a.currency)}
              {a.currency !== "CHF" && <span className={`block text-xs ${a.chf === null ? "text-warning-ink" : "text-muted-foreground"}`}>{a.chf === null ? "no rate, not in the total" : `≈ ${money(a.chf)}`}</span>}
            </span>
          </li>
        ))}
      </ul>
      {unrated.length > 0 && (
        <p className="text-warning-ink">
          Not in the total for lack of a rate: {unrated.map((a) => accountName({ ...a, kind: "account" })).join(", ")}.{" "}
          <Link href="/settings/rates" className="inline-flex min-h-11 items-center text-brand-ink underline">
            Add a rate
          </Link>
        </p>
      )}
    </div>
  );
}
