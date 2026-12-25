"use client";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { money } from "@/lib/format";

const never = () => () => {};
/** The figure last shown under each id, so a month change counts on from it. */
const shownBefore = new Map<string, number>();
const MS = 700;

/**
 * An amount (integer Rappen) that counts to its value once, when it appears. The server renders the
 * exact figure, reduced motion keeps it, and the last frame is that figure again. Screen readers get
 * only the exact one. Give it a `key` per month so that each month counts once.
 *
 * On a hard load the server's HTML can be painted before the script runs, so `count-hold`
 * (globals.css) keeps the figure back for a moment. A hydration that finds it already shown leaves
 * it: taking it back to count would be worse than no motion.
 */
export function CountUp({ id, value }: { id: string; value: number }) {
  const [shown, setShown] = useState(value);
  // True in the server's HTML and while hydrating it.
  const [held, setHeld] = useState(useSyncExternalStore(never, () => false, () => true));
  const figure = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const from = shownBefore.get(id) ?? 0;
    shownBefore.set(id, value);
    const el = figure.current!;
    const seen = el.classList.contains("count-hold") && getComputedStyle(el).visibility !== "hidden";
    setHeld(false);
    if (from === value || matchMedia("(prefers-reduced-motion: reduce)").matches || seen) return setShown(value);
    let frame = 0;
    let done = false;
    let start: number | undefined;
    const step = (now: number) => {
      start ??= now;
      const left = 1 - Math.min(1, (now - start) / MS);
      setShown(left ? Math.round(value - (value - from) * left ** 3) : value);
      if (left) frame = requestAnimationFrame(step);
      else done = true;
    };
    setShown(from);
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      // Cut off before the end (or React's development remount): the next one counts from where this began.
      if (!done) shownBefore.set(id, from);
    };
  }, [id, value]);

  return (
    <>
      <span ref={figure} aria-hidden className={held ? "count-hold" : undefined}>{money(shown)}</span>
      <span className="sr-only">{money(value)}</span>
    </>
  );
}
