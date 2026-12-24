"use client";
import { useEffect, useRef, useState } from "react";
import { money } from "@/lib/format";

const H = 220;
const PAD = { top: 12, right: 8, bottom: 24, left: 52 };

/** Monotone cubic (Fritsch and Carlson): the curve never overshoots the data between two points. */
function curve(p: [number, number][]) {
  if (p.length < 2) return "";
  const slope = p.slice(1).map(([x, y], i) => (y - p[i]![1]) / (x - p[i]![0]));
  const t = p.map((_, i) => (i === 0 ? slope[0]! : i === p.length - 1 ? slope.at(-1)! : slope[i - 1]! * slope[i]! <= 0 ? 0 : (slope[i - 1]! + slope[i]!) / 2));
  slope.forEach((s, i) => {
    if (s === 0) return void (t[i] = t[i + 1] = 0);
    const h = Math.hypot(t[i]! / s, t[i + 1]! / s);
    if (h > 3) {
      t[i] = (t[i]! * 3) / h;
      t[i + 1] = (t[i + 1]! * 3) / h;
    }
  });
  return p.slice(1).reduce((d, [x, y], i) => {
    const [x0, y0] = p[i]!;
    const dx = (x - x0) / 3;
    return `${d}C${x0 + dx},${y0 + t[i]! * dx} ${x - dx},${y - t[i + 1]! * dx} ${x},${y}`;
  }, `M${p[0]![0]},${p[0]![1]}`);
}

/** A round step giving about four grid lines. */
function scale(lo: number, hi: number) {
  const raw = Math.max(hi - lo, 10000) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((n) => n * mag).find((n) => n >= raw)!;
  const min = Math.floor(lo / step) * step;
  const max = Math.max(Math.ceil(hi / step) * step, min + step);
  return { min, max, ticks: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step) };
}

const short = (rappen: number) => {
  const chf = rappen / 100;
  return Math.abs(chf) >= 1000 ? `${Number((chf / 1000).toFixed(1))}k` : String(chf);
};
const dayName = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The balance per day. Drawn at its real width, so axis text stays 12 px; arrow keys and a tap read the values. */
export function BalanceChart({ days, label }: { days: { day: string; balance: number }[]; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [at, setAt] = useState<number>();
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.round(e!.contentRect.width))));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);

  const values = days.map((d) => d.balance);
  const { min, max, ticks } = scale(Math.min(...values), Math.max(...values));
  const w = width - PAD.left - PAD.right;
  const h = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (days.length > 1 ? (i / (days.length - 1)) * w : w / 2);
  const y = (v: number) => PAD.top + h - ((v - min) / (max - min)) * h;
  const marks = [...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])];
  const shown = at === undefined || at >= days.length ? undefined : days[at];

  const move = (e: React.KeyboardEvent) => {
    const last = days.length - 1;
    const i = at ?? last;
    const to = e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowRight" ? i + 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(last, to)));
  };
  const point = (e: React.PointerEvent<SVGSVGElement>) => {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(Math.max(0, Math.min(days.length - 1, Math.round(((left - PAD.left) / w) * (days.length - 1)))));
  };

  return (
    <div ref={box} tabIndex={0} onKeyDown={move} role="group" aria-label={`${label}. Arrow keys read each day.`} className="min-w-0 rounded-lg">
      <svg width={width} height={H} role="img" aria-label={label} onPointerDown={point} className="block max-w-full touch-pan-y">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="stroke-border" />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
              {short(t)}
            </text>
          </g>
        ))}
        {marks.map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"} className="fill-muted-foreground text-xs">
            {dayName(days[i]!.day)}
          </text>
        ))}
        <path d={curve(days.map((d, i) => [x(i), y(d.balance)]))} fill="none" strokeWidth={2} strokeLinecap="round" className="stroke-signal drop-shadow-[0_2px_6px_rgb(var(--glow)/0.6)]" />
        {shown && (
          <g>
            <line x1={x(at!)} x2={x(at!)} y1={PAD.top} y2={PAD.top + h} className="stroke-input" />
            <circle cx={x(at!)} cy={y(shown.balance)} r={4} className="fill-signal" />
          </g>
        )}
      </svg>
      <p aria-live="polite" className="min-h-5 text-sm tabular-nums">
        {shown && `${dayName(shown.day)}: ${money(shown.balance)}`}
      </p>
    </div>
  );
}
