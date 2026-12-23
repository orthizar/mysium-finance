"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { call, type CallResult } from "@/lib/call";

const field = "min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base";
const button = "min-h-11 rounded-lg border border-border px-4 text-sm";

const MESSAGES: Record<string, string> = {
  bad_instrument: "Enter an ISIN, or a coin as crypto:BTC.",
  bad_date: "Enter a date that is not in the future.",
  bad_price: "Enter a price above zero with a point as decimal separator.",
  bad_csv: "Nothing was imported. Check the header (instrument,date,price) and every line.",
  unreadable_csv: "Nothing was imported. The file is cut off: a quote is never closed.",
  too_many_rows: "Nothing was imported. Split the file: at most 5000 lines at once.",
};
const explain = (r: CallResult) =>
  r.status === 413 ? "Nothing was imported. The file is larger than 1 MB: split it." :
  r.status === 401 ? "You are signed out. Reload the page and sign in again." : (MESSAGES[r.code ?? ""] ?? "That did not work. Try again.");

/** Run a write, show its failure, and reload the values when it worked. */
function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string }>();
  async function run(method: string, path: string, body?: unknown) {
    setBusy(true);
    setNote(undefined);
    const r = await call(method, path, body);
    setBusy(false);
    setNote({ ok: r.ok, text: r.ok ? "Saved." : explain(r) });
    if (r.ok) router.refresh();
    return r.ok;
  }
  const message = note && (
    <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-sm" : "text-sm text-critical"}>
      {note.text}
    </p>
  );
  return { busy, run, message };
}

export function DeleteCoin({ coin }: { coin: string }) {
  const { busy, run, message } = useSubmit();
  return (
    <div>
      <button type="button" disabled={busy} className={button} onClick={() => run("DELETE", `/prices/coins/${encodeURIComponent(coin)}`)}>
        Remove<span className="sr-only"> {coin} and its prices</span>
      </button>
      {message}
    </div>
  );
}

export function DeletePrice({ instrument, date }: { instrument: string; date: string }) {
  const { busy, run, message } = useSubmit();
  return (
    <div>
      <button type="button" disabled={busy} className={button} onClick={() => run("DELETE", `/prices/${encodeURIComponent(instrument)}/${date}`)}>
        Delete entered price<span className="sr-only"> of {instrument} for {date}</span>
      </button>
      {message}
    </div>
  );
}

export function PriceForms() {
  const entry = useSubmit();
  const coin = useSubmit();
  const csv = useSubmit();
  const value = (e: FormEvent<HTMLFormElement>, name: string) => String(new FormData(e.currentTarget).get(name) ?? "").trim();

  return (
    <div className="space-y-4">
      <form
        className="space-y-3 rounded-xl border border-border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void entry.run("POST", "/prices", { instrument: value(e, "instrument"), date: value(e, "date"), price: value(e, "price") });
        }}
      >
        <h2 className="font-medium">Enter a price (CHF)</h2>
        <label className="block space-y-1 text-sm">
          ISIN or coin (crypto:BTC)
          <input name="instrument" required className={field} autoCapitalize="characters" />
        </label>
        <div className="flex flex-wrap gap-3">
          <label className="block min-w-0 flex-1 basis-36 space-y-1 text-sm">
            Date
            <input name="date" type="date" required className={field} />
          </label>
          <label className="block min-w-0 flex-1 basis-36 space-y-1 text-sm">
            Price per unit
            <input name="price" inputMode="decimal" required className={field} />
          </label>
        </div>
        <button disabled={entry.busy} className={button}>Save price</button>
        {entry.message}
      </form>

      <form
        className="space-y-3 rounded-xl border border-border bg-card p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const file = new FormData(e.currentTarget).get("file");
          if (file instanceof File) await csv.run("POST", "/prices/import", { csv: await file.text() });
        }}
      >
        <h2 className="font-medium">Import prices from CSV</h2>
        <p className="text-sm text-muted-foreground">
          Header <code>instrument,date,price</code> (or with semicolons). Prices in CHF, for example <code>CH0000000001,2025-01-31,101.25</code>.
        </p>
        <label className="block space-y-1 text-sm">
          CSV file
          <input name="file" type="file" accept=".csv,text/csv" required className={`${field} py-2`} />
        </label>
        <button disabled={csv.busy} className={button}>Import</button>
        {csv.message}
      </form>

      <form
        className="space-y-3 rounded-xl border border-border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void coin.run("PUT", `/prices/coins/${encodeURIComponent(value(e, "coin"))}`);
        }}
      >
        <h2 className="font-medium">Follow a coin</h2>
        <label className="block space-y-1 text-sm">
          Coin code, for example BTC
          <input name="coin" required maxLength={12} pattern="[A-Za-z0-9]+" className={field} autoCapitalize="characters" />
        </label>
        <button disabled={coin.busy} className={button}>Follow</button>
        {coin.message}
      </form>
    </div>
  );
}
