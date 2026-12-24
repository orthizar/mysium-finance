import Link from "next/link";
import { TxnRow, type Txn } from "@/components/txn-row";
import { backendJson } from "@/lib/api";
import { categories } from "@/lib/categories";

export const metadata = { title: "Transactions" };

export default async function Transactions({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const { label } = await categories();
  const { transactions } = await backendJson<{ transactions: Txn[] }>(`/v1/transactions?limit=300&q=${encodeURIComponent(q)}`);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Transactions</h1>
        <Link href="/review" className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
          To categorise
        </Link>
      </div>
      <form role="search">
        <label htmlFor="q" className="sr-only">Search transactions</label>
        <input
          id="q"
          name="q"
          type="search"
          defaultValue={q}
          placeholder="Search merchant or text"
          enterKeyHint="search"
          className="min-h-11 w-full rounded-lg border border-input bg-card px-3 text-base"
        />
      </form>
      <ul className="divide-y divide-border rounded-xl border border-border bg-card px-4">
        {transactions.map((t) => <TxnRow key={t.id} t={t} category={label(t.category_id)} />)}
        {!transactions.length && <li className="py-6 text-center text-muted-foreground">No transactions found.</li>}
      </ul>
    </div>
  );
}
