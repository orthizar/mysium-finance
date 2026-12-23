import { expect, test } from "bun:test";
import { stripMetadata } from "./strip-metadata";

const text = (s: string) => [...new TextEncoder().encode(s)];
const seg = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
/** Little-endian Exif with an orientation and a stand-in for a GPS block. */
const exif = (orientation: number) => [...text("Exif\0\0II"), 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0, ...text("GPS-MUSTERORT")];
const scan = [...seg(0xda, [1, 1, 0, 0, 63, 0]), 0x11, 0xff, 0x00, 0x22, 0xff, 0xd0, 0x33];
const latin = (b: Uint8Array) => Buffer.from(b).toString("latin1");

test("a JPEG loses Exif, XMP, comments and whatever trails it, and keeps its picture and orientation", () => {
  const picture = [...seg(0xdb, [1, 2, 3]), ...scan, ...seg(0xc4, [4]), ...scan];
  const out = stripMetadata(
    new Uint8Array([0xff, 0xd8, ...seg(0xe0, text("JFIF\0thumb")), ...seg(0xe1, exif(6)), ...seg(0xe1, text("http://ns.adobe.com/xap/1.0/\0MUSTERXMP")), ...seg(0xed, text("MUSTERIPTC")), ...seg(0xfe, text("MUSTERCOMMENT")), ...picture, 0xff, 0xd9, ...text("MUSTERTRAILER")]),
    "image/jpeg",
  )!;
  expect(latin(out)).not.toContain("MUSTER");
  const orientation = seg(0xe1, [...text("Exif\0\0MM"), 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  expect([...out]).toEqual([0xff, 0xd8, ...orientation, ...picture, 0xff, 0xd9]);
  // Upright needs no Exif at all.
  expect([...stripMetadata(new Uint8Array([0xff, 0xd8, ...seg(0xe1, exif(1)), ...picture, 0xff, 0xd9]), "image/jpeg")!]).toEqual([0xff, 0xd8, ...picture, 0xff, 0xd9]);
});

test("a JPEG keeps only what draws it: no look-alike APP14, no reserved markers", () => {
  const adobe = seg(0xee, [...text("Adobe"), 0, 100, 0, 0, 0, 0, 1]);
  const picture = [...seg(0xc0, [8, 0, 1, 0, 1, 1, 1, 17, 0]), ...seg(0xdd, [0, 4]), ...scan];
  const out = stripMetadata(
    new Uint8Array([0xff, 0xd8, ...adobe, ...seg(0xee, text("MUSTERAPP14")), ...seg(0xee, [...text("Adobe"), ...text("MUSTERLONG")]), ...seg(0x02, text("MUSTERRES")), ...seg(0xc8, text("MUSTERJPG")), ...seg(0xf7, text("MUSTERJPGN")), ...picture, 0xff, 0xd9]),
    "image/jpeg",
  )!;
  expect([...out]).toEqual([0xff, 0xd8, ...adobe, ...picture, 0xff, 0xd9]);
  // A marker without a length where a segment belongs: not walkable.
  expect(stripMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0x01, ...picture, 0xff, 0xd9]), "image/jpeg")).toBeUndefined();
});

test("a PNG keeps only the chunks that draw it", () => {
  const chunk = (type: string, data: number[]) => [0, 0, 0, data.length, ...text(type), ...data, 1, 2, 3, 4];
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const head = chunk("IHDR", [1]);
  const rest = [...chunk("PLTE", [2]), ...chunk("tRNS", [3]), ...chunk("IDAT", [4])];
  const out = stripMetadata(new Uint8Array([...sig, ...head, ...chunk("eXIf", text("MUSTERORT")), ...chunk("tEXt", text("MUSTER")), ...chunk("iTXt", text("MUSTER")), ...rest, ...chunk("IEND", text("MUSTERIEND")), ...text("MUSTERTRAILER")]), "image/png")!;
  // IEND is written anew: it carries nothing.
  expect([...out]).toEqual([...sig, ...head, ...rest, 0, 0, 0, 0, ...text("IEND"), 0xae, 0x42, 0x60, 0x82]);
});

test("what cannot be walked to its end is not passed on", () => {
  for (const b of [[0xff, 0xd8], [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1], [0xff, 0xd8, ...scan], [1, 2, 3]]) expect(stripMetadata(new Uint8Array(b), "image/jpeg")).toBeUndefined();
  expect(stripMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 9, ...text("IHDR")]), "image/png")).toBeUndefined();
});
