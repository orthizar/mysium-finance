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

const median = (values: Uint8Array) => values.sort()[values.length >> 1]!;

/** Shaded boxes: connected cells whose median (the background, not the ink) is a mid grey. */
export function shadedBoxes({ width, height }: Grey, smoothed: Uint8Array): Box[] {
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
  const boxes: Box[] = [];
  for (let start = 0; start < shaded.length; start++) {
    if (!shaded[start]) continue;
    shaded[start] = 0;
    const open = [start];
    let [x0, y0, x1, y1, n] = [w, h, 0, 0, 0];
    while (open.length) {
      const at = open.pop()!;
      const x = at % w;
      const y = (at - x) / w;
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
    boxes.push({ x0: x0 * CELL, y0: y0 * CELL, x1: (x1 + 1) * CELL, y1: (y1 + 1) * CELL });
  }
  return boxes;
}

/** The raster with the background of every shaded box made white. */
export function whitenShading(image: Grey): Grey {
  const smoothed = smooth(image);
  const pixels = new Uint8Array(image.pixels);
  for (const b of shadedBoxes(image, smoothed)) {
    const inside = new Uint8Array((b.x1 - b.x0) * (b.y1 - b.y0));
    for (let y = b.y0; y < b.y1; y++) inside.set(image.pixels.subarray(y * image.width + b.x0, y * image.width + b.x1), (y - b.y0) * (b.x1 - b.x0));
    const limit = median(inside) * INK;
    for (let y = b.y0; y < b.y1; y++)
      for (let i = y * image.width + b.x0; i < y * image.width + b.x1; i++) pixels[i] = smoothed[i]! > limit ? 255 : smoothed[i]!;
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
