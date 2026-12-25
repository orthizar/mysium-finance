import { describe, expect, test } from "bun:test";
import { readPgm, whitenShading, writePgm, type Grey } from "./ocr-shading";

/** A white page of A4 proportions; `fill` paints a rectangle. */
function page(width = 1000, height = 1400) {
  const image: Grey = { width, height, pixels: new Uint8Array(width * height).fill(255) };
  const fill = (x: number, y: number, w: number, h: number, grey: (i: number, j: number) => number) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) image.pixels[(y + j) * width + x + i] = grey(i, j);
  };
  const at = (out: Grey, x: number, y: number) => out.pixels[y * width + x]!;
  return { image, fill, at };
}

describe("whitenShading", () => {
  test("a shaded box loses its background and keeps its ink", () => {
    const { image, fill, at } = page();
    fill(700, 300, 180, 24, () => 205);
    fill(850, 306, 4, 12, () => 0);
    const out = whitenShading(image);
    expect(at(out, 720, 312)).toBe(255);
    expect(at(out, 851, 312)).toBeLessThan(60);
  });

  test("a halftone box counts as shading", () => {
    const { image, fill, at } = page();
    fill(700, 300, 180, 24, (i, j) => ((i + j) % 2 ? 255 : 160));
    expect(at(whitenShading(image), 790, 312)).toBe(255);
  });

  test("a page without boxes is unchanged: text, full-width bands, pictures, outside a box", () => {
    const { image, fill } = page();
    for (let x = 60; x < 900; x += 14) fill(x, 100, 3, 14, () => 0); // a line of thin strokes
    fill(0, 200, 1000, 24, () => 205); // full-width band
    fill(100, 500, 200, 300, () => 180); // picture
    fill(600, 900, 30, 30, () => 205); // too small
    expect(whitenShading(image).pixels).toEqual(image.pixels);
  });
});

test("PGM round trip, and a truncated file is refused", () => {
  const { image } = page(7, 5);
  image.pixels[3] = 10;
  const bytes = writePgm(image);
  expect(readPgm(bytes)).toEqual(image);
  expect(() => readPgm(bytes.subarray(0, bytes.length - 1))).toThrow("PGM");
});
