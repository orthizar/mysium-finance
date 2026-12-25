"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { CategoryPicker, type Option } from "@/components/category-picker";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { call, saveError } from "@/lib/call";
import { makesRule } from "@/lib/review";

export interface Booking {
  id: string;
  title: string;
  sub: string;
  value: string;
  moneyIn: boolean;
  merchant: string | null;
  suggested?: string;
  choices: { id: string; name: string }[];
}

/** One booking at a time, the likely categories as large choices. */
export function Inbox({ bookings, total, options, groups }: { bookings: Booking[]; total: number; options: Option[]; groups: Option[] }) {
  const router = useRouter();
  const [at, setAt] = useState(0);
  const [similar, setSimilar] = useState(true);
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);
  const index = Math.min(at, bookings.length - 1);
  const b = bookings[index];
  const shown = useRef(b?.id);

  // After a choice or a step the next booking is read out and the keyboard starts from it.
  useEffect(() => {
    if (shown.current === b?.id) return;
    shown.current = b?.id;
    heading.current?.focus();
    setError(undefined);
  }, [b?.id]);

  if (!b) return null;
  const save = (category: string) =>
    start(async () => {
      setError(undefined);
      const r = await call("POST", `/transactions/${b.id}/category`, { category, similar: makesRule(category, b.suggested, similar, b.merchant) });
      if (!r.ok) setError(saveError(r));
      else router.refresh();
    });
  return (
    <Section className="space-y-4">
      <p role="status" className="text-sm text-muted-foreground">
        {total} left
      </p>
      <div>
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold break-words">
          {b.title}
        </h2>
        <p className="text-sm break-words text-muted-foreground">{b.sub}</p>
        <p className={b.moneyIn ? "text-hero font-semibold break-words text-good-ink" : "text-hero font-semibold break-words"}>{b.value}</p>
      </div>
      {b.merchant && (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} className="size-5 shrink-0" />
          <span className="min-w-0 break-words">Always for {b.merchant}</span>
        </label>
      )}
      {b.choices.length > 0 && (
        <div role="group" aria-label="Likely categories" className="grid gap-2 sm:grid-cols-3">
          {b.choices.map((c) => (
            <Button key={c.id} disabled={busy} onClick={() => save(c.id)} className="min-h-14 flex-col gap-0! py-1 whitespace-normal!">
              {c.name}
              <span className="text-xs font-normal text-muted-foreground">{c.id === b.suggested ? "Model suggests, this booking only" : "Often used"}</span>
            </Button>
          ))}
        </div>
      )}
      <div>
        <p className="mb-1 text-sm font-medium">{b.choices.length ? "Another category" : "Category"}</p>
        {/* Keyed: the choice of the last booking must not stay selected. The checkbox above decides "always". */}
        <CategoryPicker key={b.id} txnId={b.id} value={null} options={options} groups={groups} similar={similar && !!b.merchant} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      <div className="flex justify-between gap-2">
        <Button disabled={index <= 0} onClick={() => setAt(index - 1)}>
          Back
        </Button>
        <Button disabled={index >= bookings.length - 1} onClick={() => setAt(index + 1)}>
          Skip
        </Button>
      </div>
    </Section>
  );
}
