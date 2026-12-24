import { cx } from "@/lib/cx";

/** A placeholder block; size it with `className` like the content it stands for. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("rounded-lg bg-muted motion-safe:animate-pulse", className)} />;
}

/** A loading panel shaped like a title and `rows` rows: the fallback of a `<Suspense>` around a Section. */
export function SectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="glass space-y-3 p-4 md:p-5">
      <span className="sr-only" role="status">
        Loading…
      </span>
      <Skeleton className="h-5 w-1/3" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-11" />
      ))}
    </div>
  );
}
