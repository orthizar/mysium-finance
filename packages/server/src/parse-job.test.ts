import { expect, test } from "bun:test";
import type { Extracted, ParsedDoc, Sql } from "@finance/core";
import { mayBook, OCR_NOT_BOOKED, parseFile } from "./parse-job";

/** A stand-in for postgres.js that records each statement's SQL text and parameters. */
function fakeSql(file: Record<string, unknown>) {
  const log: { text: string; params: unknown[] }[] = [];
  const tag = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    log.push({ text, params });
    if (text.startsWith("select id, owner, sha256, name, kind, mime from files")) return Promise.resolve([file]);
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

test("an OCR'd evidence document with trades and holdings never creates them", async () => {
  const evidence = {
    kind: "evidence",
    doc: "trade",
    reconciled: true,
    checks: [],
    fields: {},
    boxes: [],
    trades: [{ kind: "buy", date: "2026-01-05", isin: "XX0000000000", units: 1, total: -100, gross: -100, commission: 0, tax: 0 }],
    holdings: [{ date: "2026-01-31", isin: "XX0000000000", name: "Muster Fonds", currency: "CHF", units: 1, price: 100, value: 100 }],
  } as unknown as ParsedDoc;
  const { sql, log } = fakeSql({ id: "f1", owner: "o1", sha256: "00", kind: "dep", mime: "image/png" });
  await parseFile(sql, "f1", async () => ({ pdf: words, ocr: true }), () => evidence);
  for (const table of ["accounts", "statements", "transactions", "trades", "holdings"]) expect(inserts(log, table)).toHaveLength(0);
  expect(inserts(log, "parses")).toHaveLength(1);
});

test("a parser that throws on OCR text ends as a review parse, not a failed job", async () => {
  const { sql, log } = fakeSql({ id: "f1", owner: "o1", sha256: "00", kind: "rep", mime: "image/jpeg" });
  await parseFile(sql, "f1", async () => ({ pdf: words, ocr: true }), () => { throw new Error("no totals found"); });
  const [p] = inserts(log, "parses");
  expect(p.text).toContain("'review'");
  expect(String(p.params.find((x) => typeof x === "string" && x.includes("no totals found")))).toContain("read by OCR");
  for (const table of ["accounts", "statements", "transactions", "trades", "holdings"]) expect(inserts(log, table)).toHaveLength(0);
});

test("a parser that throws on a text PDF still fails the job", async () => {
  const { sql } = fakeSql({ id: "f1", owner: "o1", sha256: "00", kind: "rep", mime: "application/pdf" });
  await expect(parseFile(sql, "f1", async () => ({ pdf: words, ocr: false }), () => { throw new Error("boom"); })).rejects.toThrow("boom");
});

test("an unreadable or unextractable file fails the job and touches no rows", async () => {
  for (const mime of ["application/pdf", "image/jpeg"]) {
    const { sql, log } = fakeSql({ id: "f1", owner: "o1", sha256: "00", kind: "rep", mime });
    await expect(parseFile(sql, "f1", async () => { throw new Error("ENOENT"); }, () => statement)).rejects.toThrow("ENOENT");
    // Only the file lookup ran: nothing was deleted or inserted, so an imported file keeps its data.
    expect(log.filter((q) => /^(delete|insert|update)/.test(q.text))).toHaveLength(0);
  }
});

test("only a reconciled statement with an account may create bookings", () => {
  expect(mayBook({ reconciled: true, account: "CH00" })).toBe(true);
});

test("a document that does not reconcile creates nothing", () => {
  expect(mayBook({ reconciled: false, account: "CH00" })).toBe(false);
});

test("a booking confirmation and a document without an account create nothing", () => {
  expect(mayBook({ reconciled: true, account: "CH00", proof: true })).toBe(false);
  expect(mayBook({ reconciled: true })).toBe(false);
  expect(mayBook({ reconciled: true, account: "" })).toBe(false);
});
