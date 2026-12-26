/**
 * Printed forms (salary certificates, some statements) set figures in grey boxes, often as a
 * halftone in a scan. Tesseract then misreads or loses them. This finds those boxes on a grey
 * raster and whitens the background inside them; pixels outside a box are never touched, and a
 * page without shading comes back unchanged.
 */

/** Cell size in pixels for finding shaded areas, and the background grey levels that count as shading. */
const CELL = 6;
const SHADE = { min: 100, max: 238 };
/** A box's size as a fraction of the page: a cell of a form or table, not a full-width band or a picture. */
const WIDTH = { min: 0.05, max: 0.35 };
const HEIGHT = { min: 0.007, max: 0.03 };
/** Share of a box's bounding rectangle that must be shaded. */
const MIN_FILL = 0.55;
/** Inside a box, what is lighter than this share of the box's background is background. */
const INK = 0.65;
/** Ink is told from shading below this share of the background, and is black below BLACK. */
const MARK = 0.92;
const BLACK = 0.55;
/** Pixels a mark needs to count as ink and not as grain of the shading. */
const MARK_PIXELS = 20;
/**
 * A pixel is clearly lighter than the background above it by LIGHTER of what is left to white, and
 * by LIGHTER_MIN at least; more than LIGHT_SHARE of such pixels in a box is light print.
 */
const LIGHTER_MIN = 15;
const LIGHTER = 0.4;
const LIGHT_SHARE = 0.01;

export interface Grey {
  width: number;
  height: number;
  /** One byte per pixel, row by row, 0 black to 255 white. */
  pixels: Uint8Array;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 3 x 3 mean, which turns a halftone into an even grey. The outermost pixels are copied. */
function smooth({ width: w, height: h, pixels: p }: Grey): Uint8Array {
  const out = new Uint8Array(p);
  for (let y = 1; y < h - 1; y++)
    for (let i = y * w + 1; i < y * w + w - 1; i++)
      out[i] = (p[i - w - 1]! + p[i - w]! + p[i - w + 1]! + p[i - 1]! + p[i]! + p[i + 1]! + p[i + w - 1]! + p[i + w]! + p[i + w + 1]!) / 9;
  return out;
}

/** 5 x 5 mean, wide enough to even out a halftone screen before print is judged. The rim is copied. */
function evenOut({ width: w, height: h, pixels: p }: Grey): Uint8Array {
  const rows = new Uint16Array(p.length);
  for (let y = 0; y < h; y++)
    for (let i = y * w + 2; i < y * w + w - 2; i++) rows[i] = p[i - 2]! + p[i - 1]! + p[i]! + p[i + 1]! + p[i + 2]!;
  const out = new Uint8Array(p);
  for (let y = 2; y < h - 2; y++)
    for (let i = y * w + 2; i < y * w + w - 2; i++) out[i] = (rows[i - 2 * w]! + rows[i - w]! + rows[i]! + rows[i + w]! + rows[i + 2 * w]!) / 25;
  return out;
}

const median = (values: Uint8Array) => values.sort()[values.length >> 1]!;

/** A shaded box and its `core`: the box without the edges that are mostly not shading. */
export interface ShadedBox extends Box {
  core: Box;
}

/** Share of an edge row or column of cells that must be shaded to belong to the core. */
const CORE_EDGE = 0.8;

/** Shaded boxes: connected cells whose median (the background, not the ink) is a mid grey. */
export function shadedBoxes({ width, height }: Grey, smoothed: Uint8Array): ShadedBox[] {
  const w = Math.floor(width / CELL);
  const h = Math.floor(height / CELL);
  const shaded = new Uint8Array(w * h);
  const cell = new Uint8Array(CELL * CELL);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      for (let j = 0; j < CELL; j++) {
        const at = (y * CELL + j) * width + x * CELL;
        cell.set(smoothed.subarray(at, at + CELL), j * CELL);
      }
      const m = median(cell);
      if (m > SHADE.min && m < SHADE.max) shaded[y * w + x] = 1;
    }
  const boxes: ShadedBox[] = [];
  for (let start = 0; start < shaded.length; start++) {
    if (!shaded[start]) continue;
    shaded[start] = 0;
    const open = [start];
    const cells = new Set<number>();
    let [x0, y0, x1, y1, n] = [w, h, 0, 0, 0];
    while (open.length) {
      const at = open.pop()!;
      const x = at % w;
      const y = (at - x) / w;
      cells.add(at);
      [x0, y0, x1, y1, n] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y), n + 1];
      for (const next of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, at - w, at + w])
        if (shaded[next]) {
          shaded[next] = 0;
          open.push(next);
        }
    }
    const [bw, bh] = [(x1 - x0 + 1) * CELL, (y1 - y0 + 1) * CELL];
    if (bw < width * WIDTH.min || bw > width * WIDTH.max || bh < height * HEIGHT.min || bh > height * HEIGHT.max) continue;
    if (n * CELL * CELL < bw * bh * MIN_FILL) continue;
    const pixels = (l: number, t: number, r: number, b: number) => ({ x0: l * CELL, y0: t * CELL, x1: (r + 1) * CELL, y1: (b + 1) * CELL });
    boxes.push({ ...pixels(x0, y0, x1, y1), core: pixels(...core(cells, w, x0, y0, x1, y1)) });
  }
  return boxes;
}

/** The box of cells, shrunk from each side until its edge is mostly shaded. */
function core(cells: Set<number>, w: number, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  const share = (from: number, step: number, count: number) => {
    let n = 0;
    for (let i = 0; i < count; i++) if (cells.has(from + i * step)) n++;
    return n / count;
  };
  for (let moved = true; moved && x0 < x1 && y0 < y1; ) {
    moved = false;
    if (share(y0 * w + x0, w, y1 - y0 + 1) < CORE_EDGE) [x0, moved] = [x0 + 1, true];
    if (share(y0 * w + x1, w, y1 - y0 + 1) < CORE_EDGE) [x1, moved] = [x1 - 1, true];
    if (share(y0 * w + x0, 1, x1 - x0 + 1) < CORE_EDGE) [y0, moved] = [y0 + 1, true];
    if (share(y1 * w + x0, 1, x1 - x0 + 1) < CORE_EDGE) [y1, moved] = [y1 - 1, true];
  }
  return [x0, y0, x1, y1];
}

/**
 * Whether whitening a box could lose print: light print on the shading, or a mark that is nowhere
 * black (grey or faint ink), which the threshold would erase or break into other shapes. The rim
 * of the core is not looked at, where a skewed scan leaves paper.
 */
function hasPaleInk(image: Grey, even: Uint8Array, b: Box, background: number): boolean {
  const [w, h] = [b.x1 - b.x0 - 2 * CELL, b.y1 - b.y0 - 2 * CELL];
  if (w <= 0 || h <= 0) return true;
  const at = (i: number) => (b.y0 + CELL + Math.floor(i / w)) * image.width + b.x0 + CELL + (i % w);
  const lighter = background + Math.max(LIGHTER_MIN, (255 - background) * LIGHTER);
  const mark = new Uint8Array(w * h);
  let light = 0;
  for (let i = 0; i < w * h; i++) {
    const v = even[at(i)]!;
    if (v > lighter) light++;
    else if (v < background * MARK) mark[i] = 1;
  }
  if (light > w * h * LIGHT_SHARE) return true;
  for (let start = 0; start < mark.length; start++) {
    if (!mark[start]) continue;
    mark[start] = 0;
    const open = [start];
    let [n, darkest] = [0, 255];
    while (open.length) {
      const i = open.pop()!;
      n++;
      darkest = Math.min(darkest, image.pixels[at(i)]!);
      for (const next of [i % w > 0 ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w])
        if (mark[next]) {
          mark[next] = 0;
          open.push(next);
        }
    }
    if (n >= MARK_PIXELS && darkest >= background * BLACK) return true;
  }
  return false;
}

/**
 * The raster with the background of every shaded box made white. A box with light, grey or faint
 * print is left as it is.
 */
export function whitenShading(image: Grey): Grey {
  const smoothed = smooth(image);
  const even = evenOut(image);
  const pixels = new Uint8Array(image.pixels);
  for (const b of shadedBoxes(image, smoothed)) {
    const inside = new Uint8Array((b.x1 - b.x0) * (b.y1 - b.y0));
    for (let y = b.y0; y < b.y1; y++) inside.set(smoothed.subarray(y * image.width + b.x0, y * image.width + b.x1), (y - b.y0) * (b.x1 - b.x0));
    const background = median(inside);
    if (hasPaleInk(image, even, b.core, background)) continue;
    for (let y = b.y0; y < b.y1; y++)
      for (let i = y * image.width + b.x0; i < y * image.width + b.x1; i++) pixels[i] = smoothed[i]! > background * INK ? 255 : smoothed[i]!;
  }
  return { ...image, pixels };
}

const HEADER = /^P5\s+(\d+)\s+(\d+)\s+255\s/;

/** A binary PGM, as `pdftoppm -gray` writes it. */
export function readPgm(bytes: Uint8Array): Grey {
  const m = HEADER.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 40)));
  const [width, height] = [Number(m?.[1]), Number(m?.[2])];
  const pixels = bytes.subarray(m?.[0].length ?? 0);
  if (!m || pixels.length !== width * height) throw new Error("decoder wrote no readable PGM");
  return { width, height, pixels };
}

export function writePgm({ width, height, pixels }: Grey): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
  const out = new Uint8Array(head.length + pixels.length);
  out.set(head);
  out.set(pixels, head.length);
  return out;
}
