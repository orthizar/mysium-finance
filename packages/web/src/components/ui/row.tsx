import Link from "next/link";
import { cx } from "@/lib/cx";

/** Hairline-divided rows. Put it in a `<Section inset="list">`. */
export function RowList({ children, ...rest }: React.ComponentProps<"ul">) {
  return (
    <ul className="divide-y divide-border" {...rest}>
      {children}
    </ul>
  );
}

const LINE = "flex min-h-14 items-center gap-3 py-2";

/** One row. Only a row with `href` can be clicked, so only that one reacts to the pointer. */
export function Row({ href, leading, trailing, children }: { href?: string; leading?: React.ReactNode; trailing?: React.ReactNode; children: React.ReactNode }) {
  const body = (
    <>
      {leading}
      <div className="min-w-0 flex-1">{children}</div>
      {trailing}
    </>
  );
  return (
    <li>
      {href ? (
        <Link href={href} className={cx(LINE, "-mx-2 rounded-lg px-2 transition-colors duration-(--duration-state) hover:bg-muted")}>
          {body}
        </Link>
      ) : (
        <div className={LINE}>{body}</div>
      )}
    </li>
  );
}
