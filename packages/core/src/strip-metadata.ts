// What a photo says beyond its picture (where and when it was taken, by which device, thumbnails,
// a video appended by the camera) is removed before it goes to a model. An allow list over the
// container, no decoding: a file that cannot be walked to its end gives undefined and is not sent.

const PNG_SIGNATURE = 8;
/** The chunks that make the picture. Everything else (eXIf, tEXt, iTXt, zTXt, tIME, iCCP, private ones) goes. */
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

const IEND = new Uint8Array([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

export function stripMetadata(b: Uint8Array, mime: "image/png" | "image/jpeg"): Uint8Array | undefined {
  return mime === "image/png" ? png(b) : jpeg(b);
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function png(b: Uint8Array): Uint8Array | undefined {
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = [b.subarray(0, PNG_SIGNATURE)];
  for (let i = PNG_SIGNATURE; i + 12 <= b.length; ) {
    const end = i + 12 + view.getUint32(i);
    if (end > b.length) return;
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (PNG_KEEP.has(type)) out.push(b.subarray(i, end));
    // IEND is written anew, so nothing travels inside it.
    if (type === "IEND") return join([...out.slice(0, -1), IEND]);
    i = end;
  }
}

/** The Exif orientation (1 to 8) of an APP1 segment's payload, or undefined. */
function orientationOf(d: Uint8Array): number | undefined {
  if (String.fromCharCode(...d.subarray(0, 4)) !== "Exif" || d.length < 14) return;
  const t = d.subarray(6);
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const le = t[0] === 0x49;
  const ifd = v.getUint32(4, le);
  if (ifd + 2 > t.length) return;
  const n = v.getUint16(ifd, le);
  for (let i = 0; i < n && ifd + 2 + (i + 1) * 12 <= t.length; i++) {
    const at = ifd + 2 + i * 12;
    if (v.getUint16(at, le) !== 0x0112) continue;
    const o = v.getUint16(at + 8, le);
    return o >= 1 && o <= 8 ? o : undefined;
  }
}

/** An APP1 that says how to turn the picture and nothing else. */
const orientationOnly = (o: number) =>
  new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);

/**
 * The segments a picture is decoded from: frame headers (SOF, not the reserved C8), Huffman and
 * arithmetic tables, quantisation, scans, line count, restart interval, hierarchy. APPn, comments and
 * reserved markers are not among them.
 */
const structural = (marker: number) => (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) || (marker >= 0xda && marker <= 0xdf);
/** APP14 as Adobe writes it (twelve bytes starting "Adobe"), which says how the colours are coded. */
const adobe = (segment: Uint8Array) => segment[1] === 0xee && segment.length === 16 && String.fromCharCode(...segment.subarray(4, 9)) === "Adobe";

function jpeg(b: Uint8Array): Uint8Array | undefined {
  if (b[0] !== 0xff || b[1] !== 0xd8) return;
  const kept: Uint8Array[] = [];
  let orientation = 1;
  for (let i = 2; i + 1 < b.length; ) {
    if (b[i] !== 0xff) return;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++; // a fill byte
      continue;
    }
    // The end of the first picture: whatever follows (further pictures, a video) is dropped.
    if (marker === 0xd9) return join([b.subarray(0, 2), ...(orientation > 1 ? [orientationOnly(orientation)] : []), ...kept, b.subarray(i, i + 2)]);
    // TEM, the restarts and a second SOI carry no length: none belongs here.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8) || i + 4 > b.length) return;
    let end = i + 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    if (end < i + 4 || end > b.length) return;
    if (marker === 0xe1) orientation = orientationOf(b.subarray(i + 4, end)) ?? orientation;
    if (marker === 0xda) {
      // The entropy-coded data runs to the next marker that is neither stuffing nor a restart.
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !(b[end + 1]! >= 0xd0 && b[end + 1]! <= 0xd7))) end++;
    }
    const segment = b.subarray(i, end);
    if (structural(marker) || adobe(segment)) kept.push(segment);
    i = end;
  }
}
