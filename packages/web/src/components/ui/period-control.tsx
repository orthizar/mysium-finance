"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cx } from "@/lib/cx";
import { addMonths } from "@/lib/month";
import { defaultMonth, monthHref, monthTitle, partialLabel } from "@/lib/period";

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STEP: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 };

/**
 * `‹ November 2026 ›` plus a month picker (spec 3.1). The page resolves `month` from `?m=` with
 * `resolveMonth` and passes the same `today`, so server and browser agree.
 *
 * `first` is the earliest month with data: without it nothing lies before the current choice.
 * `marked` months get a dot (bookings still needing a category).
 */
export function PeriodControl({ month, today, first, marked = [] }: { month: string; today: string; first?: string; marked?: string[] }) {
  const path = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  const grid = useRef<HTMLDivElement>(null);
  const now = today.slice(0, 7);
  const min = first && first < month ? first : month;
  const href = (m: string) => monthHref(path, search, m, today);
  const partial = partialLabel(month, today);

  useEffect(() => {
    if (open) (grid.current?.querySelector<HTMLElement>("[aria-pressed=true]") ?? grid.current?.querySelector<HTMLElement>("button:enabled"))?.focus();
  }, [open]);

  // Which way the content slides: see the ViewTransition of the page.
  const toward = (m: string) => [m < month ? "month-prev" : "month-next"];
  const pick = (m: string) => {
    setOpen(false);
    router.push(href(m), { scroll: false, transitionTypes: toward(m) });
  };

  const arrows = (e: React.KeyboardEvent) => {
    const step = STEP[e.key];
    if (!step) return;
    const buttons = [...grid.current!.querySelectorAll<HTMLButtonElement>("button")];
    let i = buttons.indexOf(document.activeElement as HTMLButtonElement) + step;
    while (buttons[i]?.disabled) i += Math.sign(step);
    e.preventDefault();
    buttons[i]?.focus();
  };

  const stepper = (to: string, label: string, chevron: string, enabled: boolean) =>
    enabled ? (
      <Link href={href(to)} scroll={false} transitionTypes={toward(to)} aria-label={label} className={buttonClass({ size: "icon" })}>
        <span aria-hidden>{chevron}</span>
      </Link>
    ) : (
      <Button size="icon" aria-label={label} disabled>
        <span aria-hidden>{chevron}</span>
      </Button>
    );

  return (
    <div role="group" aria-label="Period" className="flex w-full items-center gap-2 sm:w-auto">
      {stepper(addMonths(month, -1), "Previous month", "‹", addMonths(month, -1) >= min)}
      <Button
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setYear(Number(month.slice(0, 4)));
          setOpen(true);
        }}
        className="min-w-0 flex-1 sm:min-w-44"
      >
        <span className="truncate">{monthTitle(month)}</span>
        {partial && <span className="truncate text-xs font-normal text-muted-foreground">{partial}</span>}
      </Button>
      {stepper(addMonths(month, 1), "Next month", "›", month < now)}

      <Sheet open={open} onClose={() => setOpen(false)} title="Choose a month">
        <div className="flex items-center justify-between">
          <Button size="icon" aria-label="Previous year" disabled={year <= Number(min.slice(0, 4))} onClick={() => setYear(year - 1)}>
            <span aria-hidden>‹</span>
          </Button>
          <p aria-live="polite" className="font-semibold tabular-nums">
            {year}
          </p>
          <Button size="icon" aria-label="Next year" disabled={year >= Number(now.slice(0, 4))} onClick={() => setYear(year + 1)}>
            <span aria-hidden>›</span>
          </Button>
        </div>
        <div ref={grid} onKeyDown={arrows} className="grid grid-cols-4 gap-2">
          {SHORT.map((name, i) => {
            const m = `${year}-${String(i + 1).padStart(2, "0")}`;
            const dot = marked.includes(m);
            return (
              <Button
                key={m}
                disabled={m < min || m > now}
                aria-pressed={m === month}
                aria-label={`${name} ${year}${dot ? ", has bookings to categorise" : ""}`}
                onClick={() => pick(m)}
                className={cx("relative px-0", m === month && "border-signal bg-signal/25")}
              >
                {name}
                {dot && <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warning" />}
              </Button>
            );
          })}
        </div>
        <div className="grid gap-2">
          <Button onClick={() => pick(defaultMonth(today))}>Last complete month</Button>
          <Button onClick={() => pick(now)}>This month so far</Button>
        </div>
        {marked.length > 0 && <p className="text-sm text-muted-foreground">A dot marks a month with bookings that need a category.</p>}
      </Sheet>
    </div>
  );
}
