"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { buttonClass } from "@/components/ui/button";

const SECTIONS = [
  { href: "/insights", label: "Spending" },
  { href: "/insights/investments", label: "Investments" },
  { href: "/insights/fees", label: "Fees" },
];

/** The sections of Insights. */
export function InsightsNav() {
  const path = usePathname();
  const m = useSearchParams().get("m");
  return (
    <nav aria-label="Insights sections" className="flex flex-wrap gap-2">
      {SECTIONS.map((s) => (
        <Link
          key={s.href}
          href={m ? `${s.href}?m=${encodeURIComponent(m)}` : s.href}
          aria-current={path === s.href ? "page" : undefined}
          className={buttonClass({ variant: "ghost", className: "aria-[current=page]:border-signal/40 aria-[current=page]:bg-signal/15 aria-[current=page]:text-foreground" })}
        >
          {s.label}
        </Link>
      ))}
    </nav>
  );
}
