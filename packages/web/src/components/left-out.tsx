import Link from "next/link";
import { cx } from "@/lib/cx";
import { leftOutText, type Unconverted } from "@/lib/unconverted";

export interface Left {
  label: string;
  items: readonly Unconverted[];
  /** The figure beside it is spending, shown as positive. */
  spending?: boolean;
}

/** Beside franc figures: what they do not hold, and where to enter a rate. Nothing when they hold everything. */
export function LeftOut({ lines, className }: { lines: readonly Left[]; className?: string }) {
  const shown = lines.filter((l) => l.items.length);
  if (!shown.length) return null;
  return (
    <div className={cx("text-sm", className)}>
      {shown.map((l) => (
        <p key={l.label} className="text-warning-ink tabular-nums">
          {l.label}: {leftOutText(l.items, l.spending)}
        </p>
      ))}
      <Link href="/settings/rates" className="inline-flex min-h-11 items-center text-brand-ink underline">
        Add a rate
      </Link>
    </div>
  );
}
