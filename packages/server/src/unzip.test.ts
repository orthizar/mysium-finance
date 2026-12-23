import { expect, test } from "bun:test";
import { strToU8, unzipSync, Zip, ZipDeflate, zipSync } from "fflate";
import { Hono } from "hono";
import { ingest, prestore, type IngestInput, type ZipBudget } from "./ingest";
import { fileRoutes } from "./routes/files";
import { ingestRoute } from "./routes/tokens";
import { LongerThanDeclared, unzip } from "./unzip";

// No database is touched: everything here is refused or skipped before anything is stored.
const noDb = undefined as never;
const who = { householdId: "h", userId: "u" };
const mb = 1024 * 1024;
const all = () => true;
const upload = (bytes: Uint8Array): IngestInput => ({ name: "x.zip", bytes, source: "web" });
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
/** Overwrite the declared unpacked size of every entry in the central directory. */
function declare(zip: Uint8Array, size: number) {
  const v = view(zip);
  for (let i = 0; i + 4 <= zip.length; i++) if (v.getUint32(i, true) === 0x02014b50) v.setUint32(i + 24, size, true);
  return zip;
}

test("an entry longer than it declares is aborted", () => {
  const zip = declare(zipSync({ "a.pdf": new Uint8Array(8 * mb) }), 10);
  expect(() => unzip(zip, all)).toThrow(LongerThanDeclared);
});

test("an upload with such an entry is refused", async () => {
  const zip = declare(zipSync({ "a.pdf": strToU8("%PDF-1.7 " + "x".repeat(2000)) }), 30);
  expect(await ingest(noDb, who, upload(zip))).toEqual([{ name: "a.pdf", skipped: "zip-limit" }]);
});

test("writing to the store ahead of the transaction spends the same budget and stops at it", async () => {
  const zip = zipSync({ "a.txt": strToU8("x"), "b.txt": strToU8("y") });
  const budget = { bytes: 100, entries: 3 };
  await prestore("x.zip", zip, budget); // nothing in it is a document, so no store is touched
  expect(budget).toEqual({ bytes: 94, entries: 1 });
  await prestore("x.zip", zip, budget);
  expect(budget).toEqual({ bytes: 94, entries: 1 });
});

test("reads what real archivers write, as before", () => {
  const files = { "a.pdf": strToU8("a".repeat(1000)), "Auszüge/März.pdf": strToU8("x"), "empty.pdf": new Uint8Array(0) };
  for (const zip of [zipSync(files), zipSync(files, { level: 0 }), zipSync(files, { comment: "made by a bank" })]) expect(unzip(zip, all)).toEqual(unzipSync(zip));
  // Streamed: sizes follow the data in a descriptor, only the central directory has them up front.
  const chunks: Uint8Array[] = [];
  const streamed = new Zip((_, c) => chunks.push(c));
  const entry = new ZipDeflate("s.pdf");
  streamed.add(entry);
  entry.push(strToU8("streamed ".repeat(100)), true);
  streamed.end();
  const zip = new Uint8Array(Buffer.concat(chunks));
  expect(unzip(zip, all)).toEqual(unzipSync(zip));
});

test("reads ZIP64 sizes and offsets", () => {
  const zip = zipSync({ "a.pdf": strToU8("hello ".repeat(50)) });
  const eocd = zip.length - 22;
  const central = view(zip).getUint32(eocd + 16, true);
  const extra = new Uint8Array(28);
  const e = view(extra);
  e.setUint16(0, 1, true);
  e.setUint16(2, 24, true);
  [24, 20, 42].forEach((at, i) => e.setBigUint64(4 + i * 8, BigInt(view(zip).getUint32(central + at, true)), true));
  const end = central + 46 + "a.pdf".length;
  const out = new Uint8Array(Buffer.concat([zip.subarray(0, end), extra, zip.subarray(end)]));
  const o = view(out);
  for (const at of [20, 24, 42]) o.setUint32(central + at, 0xffffffff, true);
  o.setUint16(central + 30, extra.length, true);
  o.setUint32(out.length - 22 + 12, o.getUint32(out.length - 22 + 12, true) + extra.length, true);
  expect(new TextDecoder().decode(unzip(out, all)["a.pdf"])).toBe("hello ".repeat(50));
});

// 600 entries are under the 1000 of one request, twice 600 are not.
const many = () => new File([zipSync(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`${i}.txt`, strToU8("x")])))], "many.zip");
const twice = () => {
  const fd = new FormData();
  fd.append("file", many());
  fd.append("file", many());
  return fd;
};
const refusals = (r: { skipped?: string }[]) => r.filter((x) => x.skipped === "zip-limit").length;

test("the files of one web upload share one budget", async () => {
  const res = await new Hono().route("/", fileRoutes()).request("/files", { method: "POST", body: twice() });
  expect(refusals(((await res.json()) as { results: { skipped?: string }[] }).results)).toBe(1);
});

test("the files of one token upload share one budget", async () => {
  let skipped = 0;
  const budgets = new Set<ZipBudget>();
  const app = ingestRoute({
    find: async () => ({ tokenId: "t", userId: "u", householdId: "h" }),
    touch: async () => {},
    ingest: async (w, input, budget) => {
      budgets.add(budget);
      const r = await ingest(noDb, w, input, budget);
      skipped += refusals(r);
      return r;
    },
  });
  const res = await app.request("/api/ingest", { method: "POST", headers: { authorization: "Bearer mf_x" }, body: twice() });
  expect(res.status).toBe(200);
  expect(skipped).toBe(1);
  expect(budgets.size).toBe(1);
});
