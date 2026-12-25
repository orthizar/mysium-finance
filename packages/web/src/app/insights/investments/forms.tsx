"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { call, type CallResult } from "@/lib/call";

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
    <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-sm" : "text-sm text-critical-ink"}>
      {note.text}
    </p>
  );
  return { busy, run, message };
}

export function DeleteCoin({ coin }: { coin: string }) {
  const { busy, run, message } = useSubmit();
  return (
    <div>
      <Button disabled={busy} onClick={() => run("DELETE", `/prices/coins/${encodeURIComponent(coin)}`)}>
        Remove<span className="sr-only"> {coin} and its prices</span>
      </Button>
      {message}
    </div>
  );
}

export function DeletePrice({ instrument, date }: { instrument: string; date: string }) {
  const { busy, run, message } = useSubmit();
  return (
    <div>
      <Button disabled={busy} onClick={() => run("DELETE", `/prices/${encodeURIComponent(instrument)}/${date}`)}>
        Delete entered price<span className="sr-only"> of {instrument} for {date}</span>
      </Button>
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
    <div className="grid items-start gap-4 md:gap-5 lg:grid-cols-2">
      <Section title="Enter a price (CHF)">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void entry.run("POST", "/prices", { instrument: value(e, "instrument"), date: value(e, "date"), price: value(e, "price") });
          }}
        >
          <Field label="ISIN or coin (crypto:BTC)">
            <Input name="instrument" required autoCapitalize="characters" />
          </Field>
          <div className="flex flex-wrap gap-3">
            <div className="min-w-0 flex-1 basis-36">
              <Field label="Date">
                <Input name="date" type="date" required />
              </Field>
            </div>
            <div className="min-w-0 flex-1 basis-36">
              <Field label="Price per unit">
                <Input name="price" inputMode="decimal" required />
              </Field>
            </div>
          </div>
          <Button type="submit" disabled={entry.busy}>
            Save price
          </Button>
          {entry.message}
        </form>
      </Section>

      <Section title="Import prices from CSV">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const file = new FormData(e.currentTarget).get("file");
            if (file instanceof File) await csv.run("POST", "/prices/import", { csv: await file.text() });
          }}
        >
          <p className="text-sm break-words text-muted-foreground">
            Header <code>instrument,date,price</code> (or with semicolons). Prices in CHF, for example <code>CH0000000001,2025-01-31,101.25</code>.
          </p>
          <Field label="CSV file">
            <Input name="file" type="file" accept=".csv,text/csv" required className="py-2" />
          </Field>
          <Button type="submit" disabled={csv.busy}>
            Import
          </Button>
          {csv.message}
        </form>
      </Section>

      <Section title="Follow a coin">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void coin.run("PUT", `/prices/coins/${encodeURIComponent(value(e, "coin"))}`);
          }}
        >
          <Field label="Coin code, for example BTC">
            <Input name="coin" required maxLength={12} pattern="[A-Za-z0-9]+" autoCapitalize="characters" />
          </Field>
          <Button type="submit" disabled={coin.busy}>
            Follow
          </Button>
          {coin.message}
        </form>
      </Section>
    </div>
  );
}
