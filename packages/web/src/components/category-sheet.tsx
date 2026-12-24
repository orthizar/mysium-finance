"use client";
import { Button } from "@/components/ui/button";
import { Sheet, SheetActions } from "@/components/ui/sheet";
import type { Category } from "@/lib/categories";

/** Choose a category in a sheet: one button per category, under its group. */
export function CategorySheet({
  open,
  onClose,
  onPick,
  categories,
  current,
  busy,
  error,
  title = "Choose a category",
  children,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (category: string) => void;
  categories: Category[];
  current?: string | null;
  busy?: boolean;
  error?: string;
  title?: string;
  /** Above the list: what is being changed, or an option that goes with the choice. */
  children?: React.ReactNode;
}) {
  return (
    <Sheet open={open} onClose={() => !busy && onClose()} title={title}>
      {children}
      {error && <p role="alert" className="text-sm text-critical-ink">{error}</p>}
      {categories
        .filter((g) => !g.parent)
        .map((g) => (
          <div key={g.id} role="group" aria-label={g.name}>
            <p aria-hidden className="mb-1 text-sm font-medium text-muted-foreground">{g.name}</p>
            <div className="grid grid-cols-2 gap-2">
              {categories
                .filter((c) => c.parent === g.id)
                .map((c) => (
                  <Button key={c.id} disabled={busy} aria-pressed={c.id === current} onClick={() => onPick(c.id)} className="h-auto py-2 text-left whitespace-normal aria-pressed:border-signal aria-pressed:bg-signal/25">
                    {c.name}
                  </Button>
                ))}
            </div>
          </div>
        ))}
      <SheetActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
      </SheetActions>
    </Sheet>
  );
}
