import { cx } from "@/lib/cx";

/** A `<dl>` of figures; give it the grid it needs through `className`. */
export function Stats({ children, className }: { children: React.ReactNode; className?: string }) {
  return <dl className={cx("grid gap-4", className)}>{children}</dl>;
}

const VALUE = {
  /** A figure in a set or a column: tabular digits. */
  md: "text-xl tabular-nums",
  /** The one standalone figure of a screen: proportional digits. */
  hero: "text-hero",
};

/** One labelled figure inside `Stats`. The value arrives formatted (money stays integer Rappen until here). */
export function Stat({ label, value, size = "md", hint, className }: { label: React.ReactNode; value: React.ReactNode; size?: keyof typeof VALUE; hint?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("min-w-0", className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cx("mt-1 font-semibold break-words", VALUE[size])}>{value}</dd>
      {hint && <dd className="mt-1 text-sm text-muted-foreground">{hint}</dd>}
    </div>
  );
}
