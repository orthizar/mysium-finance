/** Geometry of the line charts: a linear scale with round steps and a curve that never overshoots. */

/** Round ticks covering `min` to `max`, about `n` steps. */
export function ticks(min: number, max: number, n = 4): number[] {
  const span = max - min || Math.abs(max) || 100;
  const base = 10 ** Math.floor(Math.log10(span / n));
  const step = base * [1, 2, 2.5, 5, 10].find((s) => s * base >= span / n)!;
  const lo = Math.floor(min / step) * step;
  const out = [lo];
  while (out.at(-1)! < max || out.length < 2) out.push(lo + step * out.length);
  return out;
}

/** An axis label for an amount in Rappen: `950`, `12k`, `1.5k`, `2M`. */
export function short(rappen: number): string {
  const francs = rappen / 100;
  const abs = Math.abs(francs);
  if (abs >= 1e6) return `${Number((francs / 1e6).toFixed(2))}M`;
  if (abs >= 1000) return `${Number((francs / 1000).toFixed(2))}k`;
  return String(Math.round(francs));
}

/** SVG path through the points (ascending x): monotone cubic, Fritsch-Carlson. */
export function monotonePath(points: [number, number][]): string {
  const n = points.length;
  if (!n) return "";
  const [x0, y0] = points[0]!;
  if (n < 3) return points.map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`).join("");
  const h = points.slice(1).map((p, i) => p[0] - points[i]![0]);
  const s = points.slice(1).map((p, i) => (p[1] - points[i]![1]) / h[i]!);
  const t = points.map((_, i) => {
    if (i === 0) return s[0]!;
    if (i === n - 1) return s[n - 2]!;
    const a = s[i - 1]!;
    const b = s[i]!;
    if (a * b <= 0) return 0;
    return (3 * (h[i - 1]! + h[i]!)) / ((2 * h[i]! + h[i - 1]!) / a + (h[i]! + 2 * h[i - 1]!) / b);
  });
  // The end tangents are limited too, or the first and last segment could overshoot.
  for (let i = 0; i < n - 1; i++) {
    for (const j of [i, i + 1]) if (s[i] === 0 || t[j]! / s[i]! < 0) t[j] = 0; else if (t[j]! / s[i]! > 3) t[j] = 3 * s[i]!;
  }
  let d = `M${x0},${y0}`;
  for (let i = 0; i < n - 1; i++) {
    const [ax, ay] = points[i]!;
    const [bx, by] = points[i + 1]!;
    const k = h[i]! / 3;
    d += `C${ax + k},${ay + t[i]! * k} ${bx - k},${by - t[i + 1]! * k} ${bx},${by}`;
  }
  return d;
}
