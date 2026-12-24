"use client";
import { useEffect, useId, useRef } from "react";
import { cx } from "@/lib/cx";

/**
 * The one dialog: native and modal, so focus is trapped and returns to the opener. A bottom sheet
 * on phones, a centred panel from `sm` up. Escape and a tap on the backdrop call `onClose`; the
 * caller decides whether to close (a busy action may ignore it).
 */
export function Sheet({ open, onClose, title, children, className }: { open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The browser can close a dialog on its own (a second Escape): keep the caller's state in step.
      // The event is queued, so ignore one that arrives after the dialog has been opened again.
      onClose={(e) => !e.currentTarget.open && open && onClose()}
      // The content fills the dialog box, so a click that reaches the dialog itself is on the backdrop.
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className={cx(
        "mx-auto mt-auto mb-0 max-h-[85dvh] w-full max-w-full overscroll-contain rounded-t-xl border border-input bg-popover text-popover-foreground sm:my-auto sm:w-[calc(100%-2rem)] sm:max-w-md sm:rounded-xl",
        "backdrop:bg-black/55 backdrop:backdrop-blur-xs motion-safe:open:animate-sheet",
        className,
      )}
    >
      <div className="space-y-3 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <h2 id={id} className="text-xl font-semibold text-balance">
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}

/** The sheet's buttons, the safe one first. */
export function SheetActions({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2 pt-2">{children}</div>;
}
