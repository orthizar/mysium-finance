"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PrivateBadge } from "@/components/private-badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";
import { day } from "@/lib/format";

export interface ManualRate {
  id: string;
  currency: string;
  date: string;
  rate: string;
  private: boolean;
}

/** The currencies an account can be in, besides francs (`CURRENCIES` in core). */
const FOREIGN = ["EUR", "USD", "GBP"];

/** Rates entered by hand: the list, and the form to add one. */
export function Rates({ rates }: { rates: ManualRate[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const send = (method: string, path: string, body?: object, done?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await call(method, path, body);
      if (!r.ok) return setError(r.code === "invalid" ? "Check the date (not in the future) and the rate (a number like 0.9345)." : saveError(r));
      done?.();
      router.refresh();
    });
  return (
    <Section title="Entered by hand" className="space-y-3">
      <p className="text-sm text-muted-foreground">A rate entered here replaces the fetched one of its day, until the next one is published.</p>
      <form
        className="grid grid-cols-2 gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          send("PUT", "/fx/rates", { currency: f.get("currency"), date: f.get("date"), rate: String(f.get("rate")).trim().replace(",", "."), private: f.get("private") === "on" }, () => form.reset());
        }}
      >
        <Field label="Currency">
          <Select name="currency">
            {FOREIGN.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        <Field label="Day">
          <Input name="date" type="date" required />
        </Field>
        <div className="col-span-2 sm:col-span-1">
          <Field label="CHF for 1">
            <Input name="rate" inputMode="decimal" autoComplete="off" required />
          </Field>
        </div>
        <label className="col-span-2 flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
          <input type="checkbox" name="private" className="size-5 shrink-0 accent-(--primary)" />
          Only for my private accounts
        </label>
        <Button type="submit" variant="primary" disabled={pending} className="col-span-2 sm:col-span-1">
          Save rate
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      {rates.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {rates.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="flex flex-wrap items-center gap-2 font-medium tabular-nums">
                  1 {r.currency} = CHF {r.rate}
                  {r.private && <PrivateBadge />}
                </p>
                <p className="text-sm text-muted-foreground">{day(r.date)}</p>
              </div>
              <Button variant="ghost" disabled={pending} onClick={() => send("DELETE", `/fx/rates/${r.id}`)}>
                Remove<span className="sr-only">{` the ${r.currency} rate of ${day(r.date)}`}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
