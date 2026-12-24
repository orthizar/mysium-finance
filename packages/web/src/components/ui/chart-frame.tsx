/**
 * The frame every chart sits in (spec section 6): the note under the picture states what the axis
 * hides (a scale that does not start at zero), and the same numbers are one tap away as a real
 * `<table>`. The caller draws the SVG with `role="img"`, its `aria-label` and its keyboard reading.
 */
export function ChartFrame({ note, table, children }: { note?: React.ReactNode; table: React.ReactNode; children: React.ReactNode }) {
  return (
    <figure className="min-w-0">
      {children}
      {note && <figcaption className="mt-2 text-sm text-muted-foreground">{note}</figcaption>}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm text-brand-ink">Show as table</summary>
        <div className="overflow-x-auto">{table}</div>
      </details>
    </figure>
  );
}
