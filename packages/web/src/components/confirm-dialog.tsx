"use client";
import { Button } from "@/components/ui/button";
import { Sheet, SheetActions } from "@/components/ui/sheet";

/** A question before something that cannot be undone. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Sheet open={open} title={title} onClose={() => !busy && onCancel()}>
      <div className="space-y-2 text-sm text-muted-foreground">{children}</div>
      <SheetActions>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} disabled={busy}>
          {busy ? "Working…" : confirmLabel}
        </Button>
      </SheetActions>
    </Sheet>
  );
}
