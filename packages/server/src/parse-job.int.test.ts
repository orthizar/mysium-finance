import { CONFLICT } from "./statements";
import { BlobNotFoundError, registry, type CsvMapping, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, spyOn, test } from "bun:test";

import { addFile, asOwner, hid, ingest, integration, routes, loadMappings, matchOnUpload, parseFile } from "./int-support";
import { OCR_NOT_BOOKED } from "./parse-job";
import { SCAN_BLOCKED } from "./scan";
import { blobs } from "./store";

// Characterisation of the parse job against a real database: what it writes, replaces and refuses.
// Synthetic data only: MUSTER ANNA, Pizzeria Roma, example IBANs.
const IBAN = "CH9300762011623852957";
const IBAN_SPACED = "CH93 0076 2011 6238 5295 7";
const NS = "urn:iso:std:iso:20022:tech:xsd:camt.053.001.08";
const AGREEMENT = ["no booking another document shows is missing from this document", "no booking of this document is missing from another that covers its day", "end-of-day balances agree with other documents"];

const words: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
const noWords: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [] };
const extract = async () => ({ pdf: words, ocr: false });
const extractOcr = async () => ({ pdf: words, ocr: true });
const parseWith = (doc: ParsedDoc) => () => doc;

const statement = (over: Record<string, unknown> = {}) =>
  ({
    kind: "account",
    account: IBAN_SPACED,
    reconciled: true,
    checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }],
    opening: 100000,
    closing: 80525,
    periodStart: "2025-01-01",
    periodEnd: "2025-01-31",
    txns: [
      { date: "2025-01-05", amount: 200000, text: "Gutschrift Muster AG", details: [], boxes: [] },
      { date: "2025-01-10", amount: -4275, text: "Zahlung Pizzeria Roma", details: [], boxes: [] },
      { date: "2025-01-15", amount: -215200, text: "Dauerauftrag MUSTER ANNA", details: [], boxes: [] },
    ],
    ...over,
  }) as unknown as ParsedDoc;

const trade = (over: Record<string, unknown> = {}) => ({ kind: "buy", date: "2025-03-14", isin: "CH0000000001", name: "Muster Fonds", units: 10.5, price: 95.25, gross: 100000, commission: 150, tax: 20, total: -100170, box: { page: 1, x0: 1, y0: 2, x1: 3, y1: 4 }, ...over });
const evidence = (over: Record<string, unknown> = {}) =>
  ({
    kind: "evidence",
    doc: "dep",
    date: "2025-03-31",
    account: "DEPOT 1",
    fields: { depot: "DEPOT 1" },
    trades: [trade()],
    holdings: [{ date: "2025-03-31", isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units: 10.5, price: 96.5, value: 101325, box: { page: 2, x0: 1, y0: 2, x1: 3, y1: 4 } }],
    boxes: [],
    checks: [{ name: "totals", ok: true, expected: 1, actual: 1 }],
    reconciled: true,
    txns: [],
    ...over,
  }) as unknown as ParsedDoc;

const one = async (q: Promise<any[]>) => (await q)[0]!;
const n = async (q: Promise<any[]>) => (await one(q)).n as number;
const rowCounts = async (sql: any, owner: string) => ({
  accounts: await n(sql`select count(*)::int as n from accounts where household_id = ${hid(sql, owner)}`),
  statements: await n(sql`select count(*)::int as n from statements where household_id = ${hid(sql, owner)}`),
  transactions: await n(sql`select count(*)::int as n from transactions where household_id = ${hid(sql, owner)}`),
  trades: await n(sql`select count(*)::int as n from trades where household_id = ${hid(sql, owner)}`),
  fees: await n(sql`select count(*)::int as n from fees where household_id = ${hid(sql, owner)}`),
  holdings: await n(sql`select count(*)::int as n from holdings where household_id = ${hid(sql, owner)}`),
});
const NOTHING = { accounts: 0, statements: 0, transactions: 0, trades: 0, fees: 0, holdings: 0 };
const currentParse = async (sql: any, fileId: string) => one(sql`select parser, parser_version, status, checks, pages, summary, error from parses where file_id = ${fileId} and current`);
const parseCount = async (sql: any, fileId: string) => n(sql`select count(*)::int as n from parses where file_id = ${fileId}`);
const checkNames = (p: { checks: { name: string }[] }) => p.checks.map((c) => c.name);

const camtNtry = (amt: string, ind: string, dt: string, name: string) =>
  `<Ntry><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>${ind}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${dt}</Dt></BookgDt><ValDt><Dt>${dt}</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>${name}</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry>`;
const camtBal = (cd: string, amt: string, dt: string) => `<Bal><Tp><CdOrPrtry><Cd>${cd}</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${dt}</Dt></Dt></Bal>`;
const camtStmt = (iban: string, open: string, close: string, openDay: string, closeDay: string, entries: string[]) =>
  `<Stmt><Id>S</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct>${camtBal("OPBD", open, openDay)}${entries.join("")}${camtBal("CLBD", close, closeDay)}</Stmt>`;
const camtDoc = (...stmts: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="${NS}"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr>${stmts.join("")}</BkToCstmrStmt></Document>`;
const camtJan = camtStmt(IBAN, "1000.00", "805.25", "2025-01-01", "2025-01-31", [
  camtNtry("2000.00", "CRDT", "2025-01-05", "Muster AG"),
  camtNtry("42.75", "DBIT", "2025-01-10", "Pizzeria Roma"),
  camtNtry("2152.00", "DBIT", "2025-01-15", "MUSTER ANNA"),
]);

const csvMapping: CsvMapping = {
  name: "Example Bank",
  account: IBAN_SPACED,
  accountAnchor: { line: 0, column: 2 },
  delimiter: ";",
  skipLines: 2,
  openingBalance: { line: 0, column: 1 },
  closingBalance: { line: 1, column: 1 },
  columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" },
  dateFormat: "DD.MM.YYYY",
  number: { thousands: "'", decimal: "." },
  sign: "signed",
  order: "oldest-first",
};
const csvJan = [
  `Opening;1'000.00;${IBAN_SPACED}`,
  "Closing;805.25",
  "Date;Text;Amount;Balance",
  "05.01.2025;Salary Muster AG;2'000.00;3'000.00",
  "10.01.2025;Pizzeria Roma;-42.75;2'957.25",
  "15.01.2025;Rent MUSTER ANNA;-2'152.00;805.25",
].join("\n");

integration("parse job", (db) => {
  test("an unknown file id is a no-op", async () => {
    const { sql } = db();
    await parseFile(sql, "00000000-0000-4000-8000-000000000000", extract, parseWith(statement()));
  });

  test("a file of kind 'unknown' is classified again by name and the kind is stored", async () => {
    const { sql } = db();
    const owner = "p-reclass";
    const id = await addFile(sql, owner, "REP_2025-01.pdf", "unknown", "application/pdf", "p-reclass");
    let seen = "";
    await parseFile(sql, id, extract, (kind) => { seen = kind; return statement(); });
    expect(seen).toBe("rep");
    expect((await one(sql`select kind from files where id = ${id}`)).kind).toBe("rep");
    expect((await rowCounts(sql, owner)).transactions).toBe(3);
    expect((await currentParse(sql, id)).parser).toBe("postfinance.rep");
    // A known kind is kept, whatever the name says.
    const other = await addFile(sql, owner, "REP_other.pdf", "kk", "application/pdf", "p-reclass-2");
    await parseFile(sql, other, extract, (kind) => { seen = kind; return statement({ periodStart: "2025-05-01", periodEnd: "2025-05-31", txns: [] }); });
    expect(seen).toBe("kk");
    expect((await one(sql`select kind from files where id = ${other}`)).kind).toBe("kk");
  });

  test("a booked statement stores every column, the account without whitespace and a numbered dedupe key", async () => {
    const { sql } = db();
    const owner = "p-columns";
    const doc = statement({
      txns: [
        { date: "2025-01-05", valueDate: "2025-01-06", purchaseDate: "2025-01-04", amount: -4275, text: "Zahlung  Pizzeria Roma", details: ["Ref 1", "Ref 2"], categoryHint: "food", foreign: { currency: "EUR", amount: -4000, rate: 1.0689 }, boxes: [{ page: 1, x0: 1, y0: 2, x1: 3, y1: 4 }] },
        { date: "2025-01-05", amount: -500, text: "Kaffee", details: [], boxes: [] },
        { date: "2025-01-05", amount: -500, text: "kaffee", details: [], boxes: [] },
      ],
    });
    const id = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "p-columns");
    await parseFile(sql, id, extract, parseWith(doc));
    const acct = await one(sql`select kind, number, name from accounts where household_id = ${hid(sql, owner)}`);
    expect(acct).toEqual({ kind: "account", number: IBAN, name: null });
    const st = await one(sql`select period_start::text as s, period_end::text as e, opening::text as o, closing::text as c, reconciled, file_id from statements where household_id = ${hid(sql, owner)}`);
    expect(st).toEqual({ s: "2025-01-01", e: "2025-01-31", o: "100000", c: "80525", reconciled: true, file_id: id });
    const rows = await sql`select booking_date::text as bd, value_date::text as vd, purchase_date::text as pd, amount::text as amount, currency, text, details, counterparty, category_hint, fx, boxes, dedupe_key, category_id, file_id
                           from transactions where household_id = ${hid(sql, owner)} order by dedupe_key`;
    expect(rows.map((r) => r.dedupe_key)).toEqual([
      `${IBAN}|2025-01-05|-4275|zahlung pizzeria roma|1`,
      `${IBAN}|2025-01-05|-500|kaffee|1`,
      `${IBAN}|2025-01-05|-500|kaffee|2`,
    ]);
    const first = rows.find((r) => r.amount === "-4275")!;
    expect(first).toMatchObject({ bd: "2025-01-05", vd: "2025-01-06", pd: "2025-01-04", currency: "CHF", text: "Zahlung  Pizzeria Roma", details: ["Ref 1", "Ref 2"], category_hint: "food", category_id: null, file_id: id });
    expect(first.fx).toEqual({ currency: "EUR", amount: -4000, rate: 1.0689 });
    expect(first.boxes).toEqual([{ page: 1, x0: 1, y0: 2, x1: 3, y1: 4 }]);
    expect(typeof first.counterparty).toBe("string");
    const plain = rows.find((r) => r.amount === "-500")!;
    expect(plain).toMatchObject({ vd: null, pd: null, details: [], category_hint: null, fx: null, boxes: [] });
    // Absent means SQL NULL, not a JSON null.
    expect((await one(sql`select count(*)::int as n from transactions where household_id = ${hid(sql, owner)} and fx is null`)).n).toBe(2);
    const p = await currentParse(sql, id);
    expect(p).toMatchObject({ parser: "postfinance.rep", status: "ok", error: null });
    expect(p.pages).toEqual(words.pages);
    expect(p.summary).toEqual({ account: IBAN_SPACED, kind: "account", proof: false, periodStart: "2025-01-01", periodEnd: "2025-01-31", opening: 100000, closing: 80525, count: 3 });
    expect(checkNames(p)).toEqual(["opening + entries = closing", ...AGREEMENT]);
  });

  test("a card bill is booked without a coverage check, and an account number seen again updates its kind", async () => {
    const { sql } = db();
    const owner = "p-card";
    const id = await addFile(sql, owner, "kk.pdf", "kk", "application/pdf", "p-card");
    await parseFile(sql, id, extract, parseWith(statement({ kind: "card", account: "4111 1111 1111 1111" })));
    expect(await rowCounts(sql, owner)).toMatchObject({ accounts: 1, statements: 1, transactions: 3 });
    expect(checkNames(await currentParse(sql, id))).toEqual(["opening + entries = closing"]);
    const [a1] = await sql`select id, kind from accounts where household_id = ${hid(sql, owner)}`;
    expect(a1!.kind).toBe("card");
    // The same number arriving later as an account statement keeps the row and takes the new kind.
    const id2 = await addFile(sql, owner, "other.pdf", "rep", "application/pdf", "p-card-2");
    await parseFile(sql, id2, extract, parseWith(statement({ kind: "account", account: "4111111111111111", periodStart: "2025-06-01", periodEnd: "2025-06-30", txns: [] })));
    const accts = await sql`select id, kind, number from accounts where household_id = ${hid(sql, owner)}`;
    expect(accts).toHaveLength(1);
    expect(accts[0]).toMatchObject({ id: a1!.id, kind: "account", number: "4111111111111111" });
  });

  test("a booking confirmation (proof), a document without an account and an unreconciled one book nothing but are recorded", async () => {
    const { sql } = db();
    const owner = "p-nobook";
    const cases: [string, Record<string, unknown>, string][] = [
      ["proof", { proof: true }, "ok"],
      ["noacct", { account: "" }, "ok"],
      ["unrec", { reconciled: false }, "review"],
    ];
    for (const [name, over, status] of cases) {
      const id = await addFile(sql, owner, `${name}.pdf`, "rep", "application/pdf", `p-nobook-${name}`);
      await parseFile(sql, id, extract, parseWith(statement(over)));
      const p = await currentParse(sql, id);
      expect(p.status).toBe(status);
      expect(p.summary).toMatchObject({ count: 3, proof: name === "proof" });
      // No coverage lookup was made, so no coverage check.
      expect(checkNames(p)).toEqual(["opening + entries = closing"]);
    }
    expect(await rowCounts(sql, owner)).toEqual(NOTHING);
  });

  test("an OCR'd statement nobody confirmed is kept in review and never booked, and it drops the file's earlier bookings", async () => {
    const { sql } = db();
    const owner = "p-ocr";
    const id = await addFile(sql, owner, "scan.pdf", "rep", "application/pdf", "p-ocr");
    await parseFile(sql, id, extract, parseWith(statement()));
    expect((await rowCounts(sql, owner)).transactions).toBe(3);
    await parseFile(sql, id, extractOcr, parseWith(statement()));
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 0, transactions: 0, trades: 0, holdings: 0, fees: 0 });
    const p = await currentParse(sql, id);
    // It has no check against a printed total, so it cannot be confirmed either (scan.int.test.ts).
    expect(p).toMatchObject({ status: "review", error: SCAN_BLOCKED, parser: "postfinance.rep" });
    expect(p.summary).toMatchObject({ kind: "account", ocr: true, count: 0, scan: { bookable: false, booked: false } });
    expect(p.checks[0]).toEqual({ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 });
    expect(p.pages).toEqual(words.pages);
    expect(await parseCount(sql, id)).toBe(2);
    // A scan of another month, never seen before: no statement and no booking.
    const fresh = await addFile(sql, owner, "scan2.pdf", "rep", "application/pdf", "p-ocr-2");
    await parseFile(sql, fresh, extractOcr, parseWith(statement({ account: "CH00 OCR", periodStart: "2025-02-01", periodEnd: "2025-02-28" })));
    expect(await rowCounts(sql, owner)).toMatchObject({ accounts: 1, statements: 0, transactions: 0 });
  });

  test("an OCR'd evidence document never writes trades, fees or holdings, even when it reconciles", async () => {
    const { sql } = db();
    const owner = "p-ocr-ev";
    const id = await addFile(sql, owner, "dep.pdf", "dep", "image/jpeg", "p-ocr-ev");
    await parseFile(sql, id, extractOcr, parseWith(evidence()));
    expect(await rowCounts(sql, owner)).toEqual(NOTHING);
    expect(await currentParse(sql, id)).toMatchObject({ status: "review", error: OCR_NOT_BOOKED, summary: { kind: "evidence", ocr: true, count: 0, readAccount: "DEPOT 1" } });
  });

  test("a parser that throws on OCR text ends as a review parse; on a text PDF the job fails and the data stays", async () => {
    const { sql } = db();
    const owner = "p-throw";
    const id = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "p-throw");
    await parseFile(sql, id, extract, parseWith(statement()));
    const boom = () => { throw new Error("no totals found"); };
    await expect(parseFile(sql, id, extract, boom)).rejects.toThrow("no totals found");
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    expect(await currentParse(sql, id)).toMatchObject({ status: "ok" });
    expect(await parseCount(sql, id)).toBe(1);
    // The same throw on a scan: review with a note, nothing was parsed, so the old bookings stay.
    await parseFile(sql, id, extractOcr, boom);
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    const p = await currentParse(sql, id);
    expect(p.status).toBe("review");
    expect(p.error).toBe("read by OCR; the parser could not make sense of it: no totals found");
    expect(p.checks).toEqual([]);
    expect(p.summary).toEqual({});
    expect(p.pages).toEqual(words.pages);
  });

  test("a file that cannot be read fails the job and touches no rows", async () => {
    const { sql } = db();
    const owner = "p-unreadable";
    const id = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "p-unreadable");
    await parseFile(sql, id, extract, parseWith(statement()));
    await expect(parseFile(sql, id, async () => { throw new Error("ENOENT"); }, parseWith(statement()))).rejects.toThrow("ENOENT");
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    expect(await parseCount(sql, id)).toBe(1);
    expect(await currentParse(sql, id)).toMatchObject({ status: "ok" });
  });

  test("a document without a parser or without words is a review parse that keeps earlier bookings", async () => {
    const { sql } = db();
    const owner = "p-noparser";
    const id = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "p-noparser");
    await parseFile(sql, id, extract, parseWith(statement()));
    await parseFile(sql, id, async () => ({ pdf: noWords, ocr: false }), parseWith(statement()));
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    expect(await currentParse(sql, id)).toMatchObject({ status: "review", error: "no parser for this document type yet", parser: "postfinance.rep", checks: [], summary: {} });
    await parseFile(sql, id, async () => ({ pdf: noWords, ocr: true }), parseWith(statement()));
    expect((await currentParse(sql, id)).error).toBe("read by OCR; no parser for this document type yet");
    await parseFile(sql, id, async () => ({ pdf: noWords, ocr: false, note: "OCR timed out" }), parseWith(statement()));
    expect((await currentParse(sql, id)).error).toBe("OCR timed out");
    expect(await parseCount(sql, id)).toBe(4);
    expect(await n(sql`select count(*)::int as n from parses where file_id = ${id} and current`)).toBe(1);
  });

  test("an evidence document stores trades, holdings and fees but no booking; re-parse replaces them", async () => {
    const { sql } = db();
    const owner = "p-evidence";
    const id = await addFile(sql, owner, "dep.pdf", "dep", "application/pdf", "p-evidence");
    await parseFile(sql, id, extract, parseWith(evidence()));
    await parseFile(sql, id, extract, parseWith(evidence()));
    expect(await rowCounts(sql, owner)).toEqual({ ...NOTHING, trades: 1, fees: 1, holdings: 1 });
    const t = await one(sql`select kind, trade_date::text as d, isin, name, units::text as units, price::text as price, gross::text as gross, commission::text as commission, tax::text as tax, total::text as total, box, dedupe_key, file_id from trades where household_id = ${hid(sql, owner)}`);
    expect(t).toEqual({ kind: "buy", d: "2025-03-14", isin: "CH0000000001", name: "Muster Fonds", units: "10.500000", price: "95.250000", gross: "100000", commission: "150", tax: "20", total: "-100170", box: { page: 1, x0: 1, y0: 2, x1: 3, y1: 4 }, dedupe_key: "buy|2025-03-14|CH0000000001|10.5|-100170", file_id: id });
    const f = await one(sql`select kind, fee_date::text as d, isin, account, amount::text as amount, dedupe_key, file_id from fees where household_id = ${hid(sql, owner)}`);
    expect(f).toEqual({ kind: "commission", d: "2025-03-14", isin: "CH0000000001", account: "DEPOT 1", amount: "150", dedupe_key: "buy|2025-03-14|CH0000000001|10.5|-100170|DEPOT 1|commission|0", file_id: id });
    const h = await one(sql`select as_of::text as d, isin, name, currency, units::text as units, price::text as price, value::text as value, box, file_id from holdings where household_id = ${hid(sql, owner)}`);
    expect(h).toEqual({ d: "2025-03-31", isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units: "10.500000", price: "96.500000", value: "101325", box: { page: 2, x0: 1, y0: 2, x1: 3, y1: 4 }, file_id: id });
    const p = await currentParse(sql, id);
    expect(p).toMatchObject({ status: "ok", error: null });
    expect(p.summary).toEqual({ kind: "evidence", doc: "dep", account: "DEPOT 1", date: "2025-03-31", periodEnd: "2025-03-31", fields: { depot: "DEPOT 1" }, boxes: [], count: 0, readAccount: "DEPOT 1" });
    expect(await parseCount(sql, id)).toBe(2);
    // A trade without optional fields, and a holding without a box, store NULLs.
    const bare = await addFile(sql, owner, "dep2.pdf", "dep", "application/pdf", "p-evidence-2");
    await parseFile(sql, bare, extract, parseWith(evidence({ date: undefined, trades: [{ kind: "distribution", date: "2025-04-01", gross: 500, commission: 0, tax: 0, total: 500 }], holdings: [{ date: "2025-04-01", isin: "CH0000000002", name: "X", currency: "CHF", units: 1, price: 1, value: 100 }] })));
    const t2 = await one(sql`select isin, name, units, price, box from trades where file_id = ${bare}`);
    expect(t2).toEqual({ isin: null, name: null, units: null, price: null, box: null });
    expect((await one(sql`select box from holdings where file_id = ${bare}`)).box).toBeNull();
    expect((await one(sql`select (select count(*) from trades where file_id = ${bare} and box is null)::int + (select count(*) from holdings where file_id = ${bare} and box is null)::int as n`)).n).toBe(2);
    expect((await currentParse(sql, bare)).summary).toMatchObject({ date: null, periodEnd: null });
    expect((await rowCounts(sql, owner)).fees).toBe(1); // no commission, no fee
  });

  test("the same evidence document in a second file adds no trade, fee or holding; an unreconciled one adds nothing", async () => {
    const { sql } = db();
    const owner = "p-evidence-dup";
    const a = await addFile(sql, owner, "a.pdf", "dep", "application/pdf", "p-ev-dup-a");
    const b = await addFile(sql, owner, "b.pdf", "dep", "application/pdf", "p-ev-dup-b");
    await parseFile(sql, a, extract, parseWith(evidence()));
    await parseFile(sql, b, extract, parseWith(evidence()));
    expect(await rowCounts(sql, owner)).toEqual({ ...NOTHING, trades: 1, fees: 1, holdings: 1 });
    expect(await n(sql`select count(*)::int as n from trades where file_id = ${b}`)).toBe(0);
    const c = await addFile(sql, owner, "c.pdf", "dep", "application/pdf", "p-ev-dup-c");
    await parseFile(sql, c, extract, parseWith(evidence({ reconciled: false, trades: [trade({ date: "2025-05-02" })], holdings: [] })));
    expect(await rowCounts(sql, owner)).toEqual({ ...NOTHING, trades: 1, fees: 1, holdings: 1 });
    expect((await currentParse(sql, c)).status).toBe("review");
  });

  test("a numbered fee never removes one stored without a depot number", async () => {
    const { sql } = db();
    for (const o of ["p-legacy-a", "p-legacy-b"]) await parseFile(sql, await addFile(sql, o, "d.pdf", "dep", "application/pdf", `p-legacy-${o}`), extract, parseWith(evidence({ account: undefined })));
    await parseFile(sql, await addFile(sql, "p-legacy-a", "d2.pdf", "dep", "application/pdf", "p-legacy-a-2"), extract, parseWith(evidence()));
    expect([...(await sql`select account from fees where household_id = ${hid(sql, 'p-legacy-a')} order by account nulls first`)]).toEqual([{ account: null }, { account: "DEPOT 1" }]);
    expect([...(await sql`select account from fees where household_id = ${hid(sql, 'p-legacy-b')}`)]).toEqual([{ account: null }]);
  });

  test("re-parsing one owner's file never touches another owner's rows", async () => {
    const { sql } = db();
    for (const o of ["p-sc-a", "p-sc-b"]) await parseFile(sql, await addFile(sql, o, "d.pdf", "dep", "application/pdf", "p-sc"), extract, parseWith(evidence()));
    const a = (await one(sql`select id from files where household_id = ${hid(sql, 'p-sc-a')}`)).id as string;
    await parseFile(sql, a, extract, parseWith(statement({ account: "CH00 SC", txns: [], periodStart: "2025-09-01", periodEnd: "2025-09-30" })));
    expect(await rowCounts(sql, "p-sc-b")).toEqual({ ...NOTHING, trades: 1, fees: 1, holdings: 1 });
    expect(await rowCounts(sql, "p-sc-a")).toMatchObject({ trades: 0, fees: 0, holdings: 0, statements: 1 });
  });

  test("the per-account advisory lock is held while a parse of that account runs", async () => {
    const { sql } = db();
    const owner = "p-lock";
    const id = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "p-lock");
    let done = false;
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const taken = new Promise<void>((r) => (held = r));
    const holder = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`statement|${(await asOwner(sql, owner)).householdId}|${IBAN}`}, 0))`;
      held();
      await hold;
    });
    await taken;
    const parsing = parseFile(sql, id, extract, parseWith(statement())).then(() => (done = true));
    await Bun.sleep(400);
    expect(done).toBe(false);
    release();
    await holder;
    await parsing;
    expect(done).toBe(true);
    expect((await rowCounts(sql, owner)).transactions).toBe(3);
  });

  test("camt.053: several statements in one file are gated one by one; an unbalanced one leaves the file in review", async () => {
    const { sql } = db();
    const owner = "p-camt-multi";
    const bad = camtStmt("CH5604835012345678009", "100.00", "999.99", "2025-01-01", "2025-01-31", [camtNtry("10.00", "DBIT", "2025-01-10", "Pizzeria Roma")]);
    const id = await addFile(sql, owner, "multi.xml", "camt053", "application/xml", camtDoc(camtJan, bad));
    await parseFile(sql, id, extract);
    expect(await rowCounts(sql, owner)).toMatchObject({ accounts: 1, statements: 1, transactions: 3 });
    const p = await currentParse(sql, id);
    expect(p).toMatchObject({ parser: "camt053", status: "review", error: null, pages: [] });
    expect(checkNames(p).some((c) => c.startsWith(`statement 1 (${IBAN}, 2025-01-01 to 2025-01-31): `))).toBe(true);
    expect(p.checks.some((c: { name: string; ok: boolean }) => c.name.startsWith("statement 2 (") && !c.ok)).toBe(true);
    expect(p.summary).toMatchObject({ account: IBAN, kind: "account", proof: false, periodStart: "2025-01-01", periodEnd: "2025-01-31", opening: 100000, count: 4, statements: 2 });
  });

  test("camt.053 that cannot be parsed is a failed parse with the error, and keeps the file's earlier bookings", async () => {
    const { sql } = db();
    const owner = "p-camt-bad";
    const id = await addFile(sql, owner, "x.xml", "camt053", "application/xml", camtDoc(camtJan));
    await parseFile(sql, id, extract);
    expect((await rowCounts(sql, owner)).transactions).toBe(3);
    // The same file, whose stored bytes are now unreadable: its bookings go and the parse is recorded as failed.
    const sha = (await blobs().put(new TextEncoder().encode("<not camt"))).sha256;
    await sql`update files set sha256 = ${sha} where id = ${id}`;
    await parseFile(sql, id, extract);
    const p = await currentParse(sql, id);
    expect(p.status).toBe("failed");
    expect(typeof p.error).toBe("string");
    expect(p.summary).toMatchObject({ account: "", count: 0, statements: 0, opening: 0, closing: 0 });
    expect(p.checks).toEqual([]);
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
  });

  test("an original that cannot be read fails the job and keeps the bookings", async () => {
    const { sql } = db();
    const owner = "p-blob-gone";
    const id = await addFile(sql, owner, "gone.xml", "camt053", "application/xml", camtDoc(camtJan));
    await parseFile(sql, id, extract);
    await sql`update files set sha256 = ${"0".repeat(64)} where id = ${id}`;
    await expect(parseFile(sql, id, extract)).rejects.toThrow(BlobNotFoundError);
    expect(await currentParse(sql, id)).toMatchObject({ status: "ok" });
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
  });

  test("a CSV whose period is already covered keeps its earlier bookings and records a review parse", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "p-csv-keep";
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    const id = await addFile(sql, owner, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, id, extract);
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    expect(await currentParse(sql, id)).toMatchObject({ status: "ok", parser: "csv:Example Bank", error: null });
    // Another file's camt.053 statement now holds the same period for this account.
    const camtFile = await addFile(sql, owner, "other.xml", "camt053", "application/xml", "unused");
    const acct = (await one(sql`select id from accounts where household_id = ${hid(sql, owner)}`)).id as string;
    await sql`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled) values (${hid(sql, owner)}, ${acct}, ${camtFile}, '2025-01-01', '2025-01-31', 100000, 80525, true)`;
    await parseFile(sql, id, extract);
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 2, transactions: 3 });
    expect(await n(sql`select count(*)::int as n from transactions where file_id = ${id}`)).toBe(3);
    const p = await currentParse(sql, id);
    expect(p).toMatchObject({ status: "review", parser: "csv:Example Bank", error: CONFLICT, pages: [] });
    expect(p.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { name: string }) => c.name)).toEqual([AGREEMENT[1]]);
    expect(p.summary).toEqual({ account: IBAN, kind: "account", proof: false, periodStart: "2025-01-05", periodEnd: "2025-01-15", opening: 100000, closing: 80525, count: 3 });
    expect(await parseCount(sql, id)).toBe(2);
  });

  test("a CSV with no matching mapping records a review parse of parser 'csv' and keeps the file's bookings", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "p-csv-nomap";
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    const id = await addFile(sql, owner, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, id, extract);
    await call(owner, "DELETE", `/csv-mappings/${encodeURIComponent(csvMapping.name)}`);
    await parseFile(sql, id, extract);
    const p = await currentParse(sql, id);
    expect(p).toMatchObject({ status: "review", parser: "csv", error: "no CSV mapping is registered for this account owner", checks: [], summary: {}, pages: [] });
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    expect(await n(sql`select count(*)::int as n from parses where file_id = ${id} and current`)).toBe(1);
  });

  test("CSV mappings: loadMappings reads the household's setting and matchOnUpload explains a refusal", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "p-csv-map";
    const hh = (await asOwner(sql, owner)).householdId;
    expect(await loadMappings(sql, hh)).toEqual([]);
    await sql`insert into settings (household_id, key, value) values (${hid(sql, owner)}, 'csv_mappings', ${sql.json({ not: "an array" } as never)})`;
    expect(await loadMappings(sql, hh)).toEqual([]);
    expect(await matchOnUpload(sql, hh, new TextEncoder().encode(csvJan))).toBe("CSV skipped: no CSV mapping is registered for this account owner");
    expect(await matchOnUpload(sql, hh, new Uint8Array(5 * 1024 * 1024 + 1))).toBe("CSV larger than 5 MB");
    await sql`delete from settings where household_id = ${hid(sql, owner)}`;
    expect((await call(owner, "PUT", "/csv-mappings", csvMapping)).status).toBe(200);
    expect((await loadMappings(sql, hh)).map((m) => m.name)).toEqual(["Example Bank"]);
    expect(await matchOnUpload(sql, hh, new TextEncoder().encode(csvJan))).toBeUndefined();
    const failing = await matchOnUpload(sql, hh, new TextEncoder().encode(csvJan.replace("Closing;805.25", "Closing;805.26")));
    expect(failing).toMatch(/^CSV skipped: no registered CSV mapping matches this file and reconciles \(failed: /);
  });

  test("a CSV mapping picked at upload is stored and decides between two that match", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "p-csv-pick";
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    await call(owner, "PUT", "/csv-mappings", { ...csvMapping, name: "Copy / 2" });
    const tried = await call(owner, "POST", "/csv-mappings/test", { sample: Buffer.from(csvJan).toString("base64"), delimiter: ";", mapping: csvMapping });
    expect(tried.json.result).toMatchObject({ reconciled: true, count: 3 });
    const who = await asOwner(sql, owner);
    const bytes = new TextEncoder().encode(csvJan);
    // Without a pick it is kept for review; picking a mapping on a second upload of it takes effect.
    const [first] = await ingest(sql, who, "export.csv", bytes);
    await parseFile(sql, first!.id!, extract);
    expect(await currentParse(sql, first!.id!)).toMatchObject({ status: "review", error: expect.stringMatching(/ambiguous/) });
    const [stored] = await ingest(sql, who, "export.csv", bytes, "Copy / 2");
    expect(stored!.id).toBe(first!.id!);
    await parseFile(sql, stored!.id!, extract);
    expect(await currentParse(sql, stored!.id!)).toMatchObject({ status: "ok", parser: "csv:Copy / 2" });
    expect((await call(owner, "DELETE", `/csv-mappings?name=${encodeURIComponent("Copy / 2")}`)).status).toBe(200);
    expect((await call(owner, "GET", "/csv-mappings")).json.mappings.map((m: CsvMapping) => m.name)).toEqual(["Example Bank"]);
  });
});

integration("parse job: detection routing and the file's state", (db) => {
  const stateOf = async (sql: any, id: string) => ({ ...(await one(sql`select kind, state, doc_type from files where id = ${id}`)) });

  test("a document no parser claims is kept, unrecognised, with a parse row for the inbox", async () => {
    const { sql } = db();
    const id = await addFile(sql, "r-unknown", "letter.pdf", "unknown", "application/pdf", "unknown bytes");
    await parseFile(sql, id, extract);
    expect(await stateOf(sql, id)).toEqual({ kind: "unknown", state: "unrecognised", doc_type: null });
    expect((await currentParse(sql, id)).status).toBe("review");
  });

  test("the file name still decides when no parser is confident", async () => {
    const { sql } = db();
    const id = await addFile(sql, "r-name", "REP_1.pdf", "rep", "application/pdf", "rep bytes");
    await parseFile(sql, id, extract, parseWith(statement()));
    expect(await stateOf(sql, id)).toEqual({ kind: "rep", state: "parsed", doc_type: "postfinance.rep" });
  });

  test("an encrypted PDF is flagged for review, not retried", async () => {
    const { sql } = db();
    const id = await addFile(sql, "r-locked", "locked.pdf", "unknown", "application/pdf", "locked bytes");
    await parseFile(sql, id, async () => {
      throw Object.assign(new Error("No password given"), { name: "PasswordException" });
    });
    expect((await stateOf(sql, id)).state).toBe("review");
    expect((await currentParse(sql, id)).error).toContain("encrypted");
  });
});

integration("parse job: nothing parsed never removes bookings", (db) => {
  const booked = async (sql: any, owner: string) => {
    const id = await addFile(sql, owner, "REP_1.pdf", "rep", "application/pdf", `${owner} bytes`);
    await parseFile(sql, id, extract, parseWith(statement()));
    return id;
  };
  const kept = async (sql: any, owner: string, id: string) => {
    expect(await rowCounts(sql, owner)).toMatchObject({ statements: 1, transactions: 3 });
    expect((await currentParse(sql, id)).status).toBe("review");
    expect((await one(sql`select state from files where id = ${id}`)).state).toBe("review");
  };

  test("a reparse of a booked PDF over the page limit keeps the bookings", async () => {
    const { sql } = db();
    const id = await booked(sql, "keep-long");
    const pages = Array.from({ length: 201 }, () => words.pages[0]!);
    await parseFile(sql, id, async () => ({ pdf: { pages, words: words.words }, ocr: false }), parseWith(statement()));
    await kept(sql, "keep-long", id);
    expect((await currentParse(sql, id)).error).toContain("201 pages");
  });

  test("a reparse that two parsers claim keeps the bookings", async () => {
    const { sql } = db();
    const id = await booked(sql, "keep-tie");
    const tied = registry.slice(0, 2).map((p) => spyOn(p, "detect").mockReturnValue({ confidence: 0.9, reason: "test" }));
    try {
      await parseFile(sql, id, extract, parseWith(statement()));
    } finally {
      for (const s of tied) s.mockRestore();
    }
    await kept(sql, "keep-tie", id);
    expect((await currentParse(sql, id)).error).toContain("more than one parser");
  });

  test("a camt.053 file that can no longer be read keeps the bookings", async () => {
    const { sql } = db();
    const id = await addFile(sql, "keep-camt", "jan.xml", "camt053", "application/xml", camtDoc(camtJan));
    await parseFile(sql, id);
    const broken = (await blobs().put(new TextEncoder().encode("<a/>"))).sha256;
    await sql`update files set sha256 = ${broken} where id = ${id}`;
    await parseFile(sql, id);
    expect(await rowCounts(sql, "keep-camt")).toMatchObject({ statements: 1, transactions: 3 });
    expect((await currentParse(sql, id)).status).toBe("failed");
  });
});
