"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Field, Select } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";
import { kindLabel } from "@/lib/household";

export interface Cards {
  cards: { source: string; card: string; waiting: number; accountId: string | null }[];
  accounts: { id: string; kind: string; number: string; name: string | null; currency: string }[];
  discarded: Record<string, number>;
}

/** Which account each card pays from: asked once per card, so that payments from the phone can be booked. */
export function PhoneCards({ cards, accounts, discarded }: Cards) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const lost = Object.values(discarded).reduce((a, n) => a + n, 0);
  if (!cards.length && !lost) return null;
  return (
    <Section id="cards" title="Cards on your phone" className="space-y-3">
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      {cards.map((c) => (
        <Field key={`${c.source}|${c.card}`} label={c.card || "Card without a name"} hint={c.waiting ? `${c.waiting} ${c.waiting === 1 ? "payment waits" : "payments wait"} for an account.` : undefined}>
          <Select
            value={c.accountId ?? ""}
            disabled={pending}
            onChange={(e) => {
              const accountId = e.target.value;
              start(async () => {
                setError(undefined);
                const r = await call("PUT", "/events/cards", { source: c.source, card: c.card, accountId });
                if (!r.ok) return setError(saveError(r));
                router.refresh();
              });
            }}
          >
            <option value="" disabled>
              Choose an account
            </option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name || `${kindLabel(a.kind)} ${a.number.replace(/\s+/g, "").slice(-4)}`}
                {a.currency !== "CHF" && ` ${a.currency}`}
              </option>
            ))}
          </Select>
        </Field>
      ))}
      {cards.length > 0 && !accounts.length && <p className="text-sm text-muted-foreground">Upload a statement first: its account can then be chosen here.</p>}
      {lost > 0 && (
        <p className="text-sm text-muted-foreground">
          {lost} {lost === 1 ? "message from your phone was" : "messages from your phone were"} not understood and not stored.
        </p>
      )}
    </Section>
  );
}
