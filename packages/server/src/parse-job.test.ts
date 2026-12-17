import { expect, test } from "bun:test";
import type { Extracted, ParsedDoc, Sql } from "@finance/core";
import { OCR_NOT_BOOKED, parseFile } from "./parse-job";

/** A stand-in for postgres.js that records each statement's SQL text and parameters. */
function fakeSql(file: Record<string, unknown>) {
  const log: { text: string; params: unknown[] }[] = [];
  const tag = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    log.push({ text, params });
    if (text.startsWith("select id, owner, sha256, kind, mime from files")) return Promise.resolve([file]);
    if (text.startsWith("insert into accounts")) return Promise.resolve([{ id: "acct-1" }]);
    return Promise.resolve([]);
  };
  const tx = Object.assign(tag, { json: (v: unknown) => v });
  const sql = Object.assign(tag, { json: tx.json, begin: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) });
  return { sql: sql as unknown as Sql, log };
}

const words: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };

/** A statement that reconciles, with one booking: what a clean re-scan of an imported PDF gives. */
const statement = {
  kind: "account",
  account: "CH00 0000 0000 0000 0000 0",
  reconciled: true,
  checks: [],
  opening: 0,
  closing: -4500,
  periodStart: "2026-01-01",
  periodEnd: "2026-01-31",
  txns: [{ date: "2026-01-05", amount: -4500, text: "Pizzeria Roma", details: [], boxes: [] }],
} as unknown as ParsedDoc;

const run = async (ocr: boolean, kind = "rep") => {
  const { sql, log } = fakeSql({ id: "f1", owner: "o1", sha256: "00", kind, mime: ocr ? "image/jpeg" : "application/pdf" });
  await parseFile(sql, "f1", async () => ({ pdf: words, ocr }), () => statement);
  return log;
};
const inserts = (log: { text: string; params: unknown[] }[], table: string) => log.filter((q) => q.text.startsWith(`insert into ${table} `));

test("an OCR'd statement that reconciles is stored for review and never booked", async () => {
  const log = await run(true);
  for (const table of ["accounts", "statements", "transactions", "trades", "holdings"]) expect(inserts(log, table)).toHaveLength(0);
  const [p] = inserts(log, "parses");
  expect(p.text).toContain("'review'");
  expect(p.params).toContain(OCR_NOT_BOOKED);
});

test("the same statement from a text PDF is booked", async () => {
  const log = await run(false);
  expect(inserts(log, "statements")).toHaveLength(1);
  expect(inserts(log, "transactions")).toHaveLength(1);
});

test("an OCR'd photo of kind 'receipt' ends as a review parse", async () => {
  const { sql, log } = fakeSql({ id: "f1", owner: "o1", sha256: "00", kind: "receipt", mime: "image/jpeg" });
  await parseFile(sql, "f1", async () => ({ pdf: words, ocr: true }));
  const [p] = inserts(log, "parses");
  expect(p.params).toContain("read by OCR; no parser for this document type yet");
  expect(inserts(log, "transactions")).toHaveLength(0);
});
