"use client";
import { useEffect, useId, useRef, useState } from "react";
import { monotonePath, short, ticks } from "@/lib/chart";
import { money } from "@/lib/format";

export interface Series {
  name: string;
  /** Integer Rappen; `null` is a gap, never drawn as zero. */
  values: (number | null)[];
  dashed?: boolean;
}

const H = 220;
const LEFT = 44;
const RIGHT = 12;
const TOP = 12;
const BOTTOM = 26;

/**
 * Lines over months, drawn at the real width so that axis text stays 12 px. Arrow keys, Home and End
 * (or a pointer) pick a month; its values are written under the picture. No area fill.
 */
export function LineChart({ series, labels, names, label, fromZero = false }: { series: Series[]; labels: string[]; names: string[]; label: string; fromZero?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(288);
  const [picked, setPicked] = useState<number>();
  const readout = useId();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.clientWidth && setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const marks = ticks(fromZero ? Math.min(0, ...all) : Math.min(...all), Math.max(...all));
  const lo = marks[0]!;
  const hi = marks.at(-1)!;
  const last = labels.length - 1;
  const x = (i: number) => (last ? LEFT + (i * (width - LEFT - RIGHT)) / last : (LEFT + width - RIGHT) / 2);
  const y = (v: number) => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP - BOTTOM);
  // As many month labels as fit without touching, counted back from the newest.
  const every = Math.max(1, Math.ceil((labels.length * 42) / (width - LEFT)));
  const at = Math.min(picked ?? last, last);

  const runs = (values: (number | null)[]) => {
    const out: [number, number][][] = [[]];
    values.forEach((v, i) => (v === null ? out.push([]) : out.at(-1)!.push([x(i), y(v)])));
    return out.filter((r) => r.length);
  };

  const keys = (e: React.KeyboardEvent) => {
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPicked(Math.max(0, Math.min(last, to)));
  };
  const point = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setPicked(Math.max(0, Math.min(last, Math.round(((px - LEFT) / (width - LEFT - RIGHT)) * last))));
  };

  return (
    <div ref={box} className="min-w-0">
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {series.map((s) => (
            <li key={s.name} className="flex items-center gap-2">
              <span aria-hidden className={`w-5 border-t-2 ${s.dashed ? "border-dashed border-muted-foreground" : "border-chart-1"}`} />
              {s.name}
            </li>
          ))}
        </ul>
      )}
      <svg
        width={width}
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        tabIndex={0}
        aria-label={`${label}. Use the arrow keys to read values.`}
        aria-describedby={readout}
        onKeyDown={keys}
        onPointerDown={point}
        onPointerMove={point}
        className="block max-w-full touch-pan-y rounded-lg text-xs"
      >
        {marks.map((v) => (
          <g key={v}>
            <line x1={LEFT} x2={width - RIGHT} y1={y(v)} y2={y(v)} className="stroke-border" />
            <text x={LEFT - 6} y={y(v) + 4} textAnchor="end" className="fill-muted-foreground">
              {short(v)}
            </text>
          </g>
        ))}
        {labels.map((l, i) =>
          (last - i) % every === 0 ? (
            <text key={i} x={x(i)} y={H - 6} textAnchor={last && i === last ? "end" : "middle"} className="fill-muted-foreground">
              {l}
            </text>
          ) : null,
        )}
        <line x1={x(at)} x2={x(at)} y1={TOP} y2={H - BOTTOM} strokeDasharray="3 3" className="stroke-input" />
        {[...series].reverse().map((s) => (
          <g key={s.name} fill="none" strokeLinecap="round" className={s.dashed ? "stroke-muted-foreground" : "stroke-chart-1"}>
            {runs(s.values).map((run, i) =>
              run.length === 1 ? (
                <circle key={i} cx={run[0]![0]} cy={run[0]![1]} r={3} strokeWidth={2} />
              ) : (
                <g key={i}>
                  {!s.dashed && <path d={monotonePath(run)} strokeWidth={7} opacity={0.18} />}
                  <path d={monotonePath(run)} strokeWidth={2.2} strokeDasharray={s.dashed ? "5 5" : undefined} />
                </g>
              ),
            )}
            {s.values[at] !== null && <circle cx={x(at)} cy={y(s.values[at]!)} r={4} strokeWidth={2} className="fill-popover" />}
          </g>
        ))}
      </svg>
      <p id={readout} aria-live="polite" className="mt-1 text-sm tabular-nums">
        <span className="font-semibold">{names[at]}</span>
        {series.map((s) => (
          <span key={s.name} className="text-muted-foreground">
            {" · "}
            {series.length > 1 && `${s.name} `}
            <span className="text-foreground">{s.values[at] === null ? "no data" : money(s.values[at])}</span>
          </span>
        ))}
      </p>
    </div>
  );
}
