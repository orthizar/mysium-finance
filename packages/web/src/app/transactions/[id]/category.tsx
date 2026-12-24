"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CategorySheet } from "@/components/category-sheet";
import { Button } from "@/components/ui/button";
import { call, saveError } from "@/lib/call";
import type { Category } from "@/lib/categories";

/** The category as a row that opens the choices; a merchant's booking can make it a rule. */
export function CategoryRow({ txnId, value, categories, merchant, suggested }: { txnId: string; value: string | null; categories: Category[]; merchant?: string | null; suggested?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [similar, setSimilar] = useState(true);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const current = categories.find((c) => c.id === value);
  const offer = categories.find((c) => c.id === suggested);
  const save = (category: string, rule: boolean) =>
    start(async () => {
      setError(undefined);
      const r = await call("POST", `/transactions/${txnId}/category`, { category, similar: rule });
      if (!r.ok) return setError(saveError(r));
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button aria-haspopup="dialog" onClick={() => setOpen(true)} className="h-auto w-full justify-between! py-2">
        <span className="text-muted-foreground">Category</span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{current?.name ?? "Choose"}</span>
          <span aria-hidden>›</span>
        </span>
      </Button>
      {/* A model's answer is used for this booking only: no rule comes from it. */}
      {offer && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Model suggests {offer.name}</span>
          <Button disabled={pending} onClick={() => save(offer.id, false)}>
            Use
          </Button>
        </div>
      )}
      {error && !open && <p role="alert" className="text-sm text-critical-ink">{error}</p>}
      <CategorySheet open={open} onClose={() => setOpen(false)} onPick={(c) => save(c, similar && Boolean(merchant))} categories={categories} current={value} busy={pending} error={error}>
        {merchant && (
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-(--primary)" checked={similar} onChange={(e) => setSimilar(e.target.checked)} />
            Always for {merchant}
          </label>
        )}
      </CategorySheet>
    </>
  );
}
