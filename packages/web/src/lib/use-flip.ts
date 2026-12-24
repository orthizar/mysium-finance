import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Rows marked `data-flip={id}` under `parent` glide from their old place when `order` changes (a new
 * sort); a row that was not there fades in. Nothing moves with reduced motion.
 */
export function useFlip(parent: RefObject<HTMLElement | null>, order: string) {
  const seen = useRef<{ order: string; top: Map<string, number> }>(undefined);
  useLayoutEffect(() => {
    const before = seen.current;
    const rows = [...(parent.current?.querySelectorAll<HTMLElement>("[data-flip]") ?? [])];
    seen.current = { order, top: new Map(rows.map((r) => [r.dataset.flip!, r.offsetTop])) };
    if (!before || before.order === order || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const row of rows) {
      const was = before.top.get(row.dataset.flip!);
      row.animate(was === undefined ? [{ opacity: 0 }, { opacity: 1 }] : [{ translate: `0 ${was - row.offsetTop}px` }, { translate: "0 0" }], { duration: 240, easing: "ease-out" });
    }
  });
}
