/**
 * Read a ZIP from its central directory, never inflating an entry past the size it declares.
 * fflate's `unzipSync` keeps inflating (and dropping) whatever follows, up to about a thousand
 * times the compressed size per entry, and entries may share their compressed data.
 */
import { inflateRawSync } from "node:zlib";

/** An entry's data does not fit the size its archive declares for it. */
export class LongerThanDeclared extends Error {}

export interface Entry {
  name: string;
  /** Compressed size: what reading the entry takes in. */
  size: number;
  /** Declared unpacked size: the most reading it gives out. */
  originalSize: number;
}

/** The entries `wanted` takes, by name. It is asked before an entry is read, and may throw to stop. */
export function unzip(zip: Uint8Array, wanted: (e: Entry) => boolean): Record<string, Uint8Array> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (at: number) => v.getUint16(at, true);
  const u32 = (at: number) => v.getUint32(at, true);
  const u64 = (at: number) => Number(v.getBigUint64(at, true));
  const invalid = () => new Error("invalid zip data");

  // The end record sits in front of a comment of at most 65535 bytes.
  let end = zip.length - 22;
  while (end >= 0 && zip.length - end <= 65557 && u32(end) !== 0x06054b50) end--;
  if (end < 0 || u32(end) !== 0x06054b50) throw invalid();
  let count = u16(end + 10);
  let at = u32(end + 16);
  if (end >= 20 && u32(end - 20) === 0x07064b50) {
    const end64 = u64(end - 12);
    if (u32(end64) === 0x06064b50) [count, at] = [u64(end64 + 32), u64(end64 + 48)];
  }

  const out: Record<string, Uint8Array> = {};
  for (let i = 0; i < count; i++) {
    if (u32(at) !== 0x02014b50) throw invalid();
    const [flags, method, nameLength, extraLength, commentLength] = [u16(at + 8), u16(at + 10), u16(at + 28), u16(at + 30), u16(at + 32)];
    let [size, originalSize, local] = [u32(at + 20), u32(at + 24), u32(at + 42)];
    const name = Buffer.from(zip.subarray(at + 46, at + 46 + nameLength)).toString(flags & 0x800 ? "utf8" : "latin1");
    // ZIP64: a field that does not fit is all ones, and its value follows in extra field 1, in this order.
    const extraEnd = at + 46 + nameLength + extraLength;
    for (let x = at + 46 + nameLength; x + 4 <= extraEnd; x += 4 + u16(x + 2)) {
      if (u16(x) !== 1) continue;
      let p = x + 4;
      const next = () => u64((p += 8) - 8);
      if (originalSize === 0xffffffff) originalSize = next();
      if (size === 0xffffffff) size = next();
      if (local === 0xffffffff) local = next();
    }
    at = extraEnd + commentLength;
    if (!wanted({ name, size, originalSize })) continue;
    if (u32(local) !== 0x04034b50) throw invalid();
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + size > zip.length) throw invalid();
    const data = zip.subarray(start, start + size);
    if (method === 0) out[name] = data;
    else if (method === 8) out[name] = inflate(data, originalSize);
    else throw new Error(`unknown compression type ${method}`);
  }
  return out;
}

function inflate(data: Uint8Array, declared: number): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = inflateRawSync(data, { maxOutputLength: Math.max(declared, 1) });
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new LongerThanDeclared();
    throw e;
  }
  if (bytes.length > declared) throw new LongerThanDeclared();
  return bytes;
}
