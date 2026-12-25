import { badges, HELD_LABEL, SOURCE_LABEL, type Held } from "@/lib/sources";

const BADGE = "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap";

/** Where a booking was recorded, whether a statement has it, and whether it counts. Words, never colour alone. */
export function SourceBadges({ sources, unconfirmed, held }: { sources: string[]; unconfirmed: boolean; held: Held | null }) {
  return (
    <>
      {badges(sources).map((s) => (
        <span key={s} className={`${BADGE} border-border text-muted-foreground`}>
          {SOURCE_LABEL[s] ?? s}
        </span>
      ))}
      {held ? <span className={`${BADGE} border-warning text-warning-ink`}>{HELD_LABEL[held]}</span> : unconfirmed && <span className={`${BADGE} border-border text-muted-foreground`}>Unconfirmed</span>}
    </>
  );
}
