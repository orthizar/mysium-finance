import type { CsvMapping, Extracted, ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { addFile, hid, integration, routes, parseFile } from "./int-support";


// Synthetic data only: MUSTER ANNA, Pizzeria Roma, example IBANs.
const IBAN = "CH9300762011623852957";
const IBAN_SPACED = "CH93 0076 2011 6238 5295 7";
const NS = "urn:iso:std:iso:20022:tech:xsd:camt.053.001.08";

const bal = (cd: string, amt: string, ind: string, dt: string) => `<Bal><Tp><CdOrPrtry><Cd>${cd}</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>${ind}</CdtDbtInd><Dt><Dt>${dt}</Dt></Dt></Bal>`;
const ntry = (amt: string, ind: string, dt: string, name: string) =>
  `<Ntry><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>${ind}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${dt}</Dt></BookgDt><ValDt><Dt>${dt}</Dt></ValDt><NtryDtls><TxDtls><RltdPties><${ind === "DBIT" ? "Cdtr" : "Dbtr"}><Nm>${name}</Nm></${ind === "DBIT" ? "Cdtr" : "Dbtr"}></RltdPties></TxDtls></NtryDtls></Ntry>`;
const camt = (open: string, openDay: string, close: string, closeDay: string, entries: string[], iban = IBAN) =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="${NS}"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr><Stmt><Id>S1</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct>${bal("OPBD", open, "CRDT", openDay)}${entries.join("")}${bal("CLBD", close, "CRDT", closeDay)}</Stmt></BkToCstmrStmt></Document>`;

/** January: 1000.00 + 2000.00 - 42.75 - 2152.00 = 805.25 */
const camtJan = camt("1000.00", "2025-01-01", "805.25", "2025-01-31", [
  ntry("2000.00", "CRDT", "2025-01-05", "Muster AG"),
  ntry("42.75", "DBIT", "2025-01-10", "Pizzeria Roma"),
  ntry("2152.00", "DBIT", "2025-01-15", "MUSTER ANNA"),
]);
/** February opens on the day January closed, with the same balance: adjacent and chained. */
const camtFeb = camt("805.25", "2025-01-31", "755.25", "2025-02-28", [ntry("50.00", "DBIT", "2025-02-10", "Pizzeria Roma")]);
/** The same February with an opening balance that does not follow January: a real overlap on the shared day. */
const camtFebBroken = camt("900.00", "2025-01-31", "850.00", "2025-02-28", [ntry("50.00", "DBIT", "2025-02-10", "Pizzeria Roma")]);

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

const words: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
const extract = async () => ({ pdf: words, ocr: false });
const pdfStatement = (over: Record<string, unknown> = {}) =>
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
const pdfParse = (stmt: ParsedDoc) => () => stmt;

const counts = async (sql: any, owner: string) => {
  const one = async (q: Promise<any[]>) => (await q)[0]!.n as number;
  return {
    accounts: await one(sql`select count(*)::int as n from accounts where household_id = ${hid(sql, owner)}`),
    statements: await one(sql`select count(*)::int as n from statements where household_id = ${hid(sql, owner)}`),
    transactions: await one(sql`select count(*)::int as n from transactions where household_id = ${hid(sql, owner)}`),
  };
};
const parseOf = async (sql: any, fileId: string) => (await sql`select status, checks, parser from parses where file_id = ${fileId} and current`)[0]!;
const failedChecks = (p: { checks: { name: string; ok: boolean }[] }) => p.checks.filter((c) => !c.ok).map((c) => c.name);
const COVERAGE = "period not already booked from another statement";

integration("statements", (db) => {
  test("a reconciled PDF statement books once, and a re-parse replaces its bookings", async () => {
    const { sql } = db();
    const owner = "pdf-once";
    const id = await addFile(sql, owner, "konto-2025-01.pdf", "rep", "application/pdf", "pdf-once");
    await parseFile(sql, id, extract, pdfParse(pdfStatement()));
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    const [acct] = await sql`select number from accounts where household_id = ${hid(sql, owner)}`;
    expect(acct!.number).toBe(IBAN);
    const before = (await sql`select id from transactions where household_id = ${hid(sql, owner)}`).map((r) => r.id);
    await parseFile(sql, id, extract, pdfParse(pdfStatement()));
    await parseFile(sql, id, extract, pdfParse(pdfStatement()));
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    // Replaced, not kept: the rows are new, and exactly one parse is current.
    expect((await sql`select id from transactions where household_id = ${hid(sql, owner)}`).map((r) => r.id).some((i) => before.includes(i))).toBe(false);
    expect([...(await sql`select status from parses where file_id = ${id} and current`)]).toEqual([{ status: "ok" }]);
    expect([...(await sql`select amount::text as amount from transactions where household_id = ${hid(sql, owner)} order by booking_date`)]).toEqual([{ amount: "200000" }, { amount: "-4275" }, { amount: "-215200" }]);
  });

  test("a PDF statement that does not reconcile creates no account, statement or booking (#57)", async () => {
    const { sql } = db();
    const owner = "pdf-bad";
    const id = await addFile(sql, owner, "konto-bad.pdf", "rep", "application/pdf", "pdf-bad");
    await parseFile(sql, id, extract, pdfParse(pdfStatement({ reconciled: false, checks: [{ name: "opening + entries = closing", ok: false, expected: 0, actual: 5 }] })));
    expect(await counts(sql, owner)).toEqual({ accounts: 0, statements: 0, transactions: 0 });
    expect(await parseOf(sql, id)).toMatchObject({ status: "review" });
  });

  test("a document that stops reconciling on re-parse drops its old bookings and books nothing", async () => {
    const { sql } = db();
    const owner = "pdf-regress";
    const id = await addFile(sql, owner, "konto-regress.pdf", "rep", "application/pdf", "pdf-regress");
    await parseFile(sql, id, extract, pdfParse(pdfStatement()));
    expect((await counts(sql, owner)).transactions).toBe(3);
    await parseFile(sql, id, extract, pdfParse(pdfStatement({ reconciled: false })));
    expect(await counts(sql, owner)).toMatchObject({ statements: 0, transactions: 0 });
    expect(await parseOf(sql, id)).toMatchObject({ status: "review" });
  });

  test("the same booking in two PDFs of one owner is stored once (dedupe key)", async () => {
    const { sql } = db();
    const owner = "pdf-twice";
    const a = await addFile(sql, owner, "a.pdf", "rep", "application/pdf", "pdf-twice-a");
    const b = await addFile(sql, owner, "b.pdf", "rep", "application/pdf", "pdf-twice-b");
    await parseFile(sql, a, extract, pdfParse(pdfStatement()));
    await parseFile(sql, b, extract, pdfParse(pdfStatement()));
    expect((await counts(sql, owner)).transactions).toBe(3);
  });

  test("camt.053 books once and a re-parse replaces; adjacent months with chained balances both book", async () => {
    const { sql } = db();
    const owner = "camt-adjacent";
    const jan = await addFile(sql, owner, "2025-01.xml", "camt053", "application/xml", camtJan);
    await parseFile(sql, jan, extract);
    await parseFile(sql, jan, extract);
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    expect(await parseOf(sql, jan)).toMatchObject({ status: "ok" });
    const feb = await addFile(sql, owner, "2025-02.xml", "camt053", "application/xml", camtFeb);
    await parseFile(sql, feb, extract);
    expect(await parseOf(sql, feb)).toMatchObject({ status: "ok" });
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 2, transactions: 4 });
  });

  test("a camt.053 whose opening does not follow the previous closing is an overlap: evidence only, in review", async () => {
    const { sql } = db();
    const owner = "camt-broken-chain";
    await parseFile(sql, await addFile(sql, owner, "2025-01.xml", "camt053", "application/xml", camtJan), extract);
    const feb = await addFile(sql, owner, "2025-02.xml", "camt053", "application/xml", camtFebBroken);
    await parseFile(sql, feb, extract);
    const p = await parseOf(sql, feb);
    expect(p.status).toBe("review");
    expect(failedChecks(p).some((n: string) => n.includes(COVERAGE))).toBe(true);
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
  });

  test("a EUR camt.053 books into its own account beside the franc one, and only its own currency covers it", async () => {
    const { sql } = db();
    const owner = "o-eur";
    const chf = await addFile(sql, owner, "chf.xml", "camt053", "application/xml", camtJan);
    const eur = await addFile(sql, owner, "eur.xml", "camt053", "application/xml", camtJan.replaceAll('Ccy="CHF"', 'Ccy="EUR"'));
    const again = await addFile(sql, owner, "eur2.xml", "camt053", "application/xml", camtJan.replaceAll('Ccy="CHF"', 'Ccy="EUR"').replace("M1", "M2"));
    for (const id of [chf, eur, again]) await parseFile(sql, id);
    const got = await sql`select currency, count(*)::int as n from transactions where household_id = ${hid(sql, owner)} group by currency order by currency`;
    expect(got.map((r) => [r.currency, r.n])).toEqual([["CHF", 3], ["EUR", 3]]);
    const [p] = await sql`select status, summary from parses where file_id = ${again} and current`;
    expect(p!.status).toBe("review");
    const [f] = await sql`select summary from parses where file_id = ${eur} and current`;
    expect(f!.summary).toMatchObject({ currency: "EUR", opening: 100000, closing: 80525 });
  });

  test("a CSV mapped as EUR books into the EUR account; a second mapping in francs makes the file ambiguous", async () => {
    const { sql } = db();
    const owner = "csv-eur";
    const call = await routes(sql);
    expect((await call(owner, "PUT", "/csv-mappings", { ...csvMapping, currency: "EUR" })).status).toBe(200);
    const id = await addFile(sql, owner, "eur.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, id);
    const got = await sql`select currency, count(*)::int as n from transactions where household_id = ${hid(sql, owner)} group by currency`;
    expect(got.map((r) => [r.currency, r.n])).toEqual([["EUR", 3]]);
    expect((await call(owner, "PUT", "/csv-mappings", { ...csvMapping, name: "Francs" })).status).toBe(200);
    await parseFile(sql, id);
    expect((await parseOf(sql, id)).status).toBe("review");
    // What was booked stays.
    expect((await counts(sql, owner)).transactions).toBe(3);
  });

  const eurMapping = { ...csvMapping, name: "Euro", currency: "EUR" as const };
  const currencies = async (sql: any, owner: string) => (await sql`select currency, count(*)::int as n from transactions where household_id = ${hid(sql, owner)} group by currency order by currency`).map((r: any) => `${r.currency} ${r.n}`);
  const reason = async (sql: any, id: string) => (await sql`select error from parses where file_id = ${id} and current`)[0]!.error as string;
  const pick = (sql: any, id: string, name: string) => sql`update files set csv_mapping = ${name} where id = ${id}`;

  test("a picked mapping that is gone sends the file to review instead of choosing another", async () => {
    const { sql } = db();
    const owner = "csv-gone";
    const call = await routes(sql);
    await call(owner, "PUT", "/csv-mappings", eurMapping);
    const id = await addFile(sql, owner, "eur.csv", "csv", "text/csv", csvJan);
    await pick(sql, id, "Euro");
    await parseFile(sql, id);
    await call(owner, "DELETE", "/csv-mappings?name=Euro");
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    await parseFile(sql, id);
    expect((await parseOf(sql, id)).status).toBe("review");
    expect(await reason(sql, id)).toContain("no longer exists");
    expect(await currencies(sql, owner)).toEqual(["EUR 3"]);
  });

  test("with an account of the number in another currency, an unchecked mapping waits for the uploader to pick", async () => {
    const { sql } = db();
    const owner = "csv-ask";
    const call = await routes(sql);
    await parseFile(sql, await addFile(sql, owner, "eur.xml", "camt053", "application/xml", camtFeb.replaceAll('Ccy="CHF"', 'Ccy="EUR"')));
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    const id = await addFile(sql, owner, "jan.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, id);
    expect((await parseOf(sql, id)).status).toBe("review");
    expect(await reason(sql, id)).toContain("pick the mapping");
    expect(await currencies(sql, owner)).toEqual(["EUR 1"]);
    await pick(sql, id, csvMapping.name);
    await parseFile(sql, id);
    expect(await currencies(sql, owner)).toEqual(["CHF 3", "EUR 1"]);
  });

  test("a mapping that reads the currency from the file books without asking, and a mismatch waits", async () => {
    const { sql } = db();
    const owner = "csv-check";
    const call = await routes(sql);
    const checked = { ...csvMapping, currencyAnchor: { line: 1, column: 2 } };
    const stating = (ccy: string) => csvJan.replace("Closing;805.25", `Closing;805.25;${ccy}`);
    await parseFile(sql, await addFile(sql, owner, "eur.xml", "camt053", "application/xml", camtFeb.replaceAll('Ccy="CHF"', 'Ccy="EUR"')));
    expect((await call(owner, "PUT", "/csv-mappings", checked)).status).toBe(200);
    const wrong = await addFile(sql, owner, "eur.csv", "csv", "text/csv", stating("EUR"));
    await parseFile(sql, wrong);
    expect((await parseOf(sql, wrong)).status).toBe("review");
    expect(failedChecks(await parseOf(sql, wrong))).toEqual(["the file states the mapping's currency"]);
    const right = await addFile(sql, owner, "chf.csv", "csv", "text/csv", stating("CHF"));
    await parseFile(sql, right);
    expect(await currencies(sql, owner)).toEqual(["CHF 3", "EUR 1"]);
  });

  test("camt.053 after the PDF of the same month: evidence only", async () => {
    const { sql } = db();
    const owner = "pdf-then-camt";
    await parseFile(sql, await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "pdf-then-camt"), extract, pdfParse(pdfStatement()));
    const x = await addFile(sql, owner, "2025-01.xml", "camt053", "application/xml", camtJan);
    await parseFile(sql, x, extract);
    expect((await parseOf(sql, x)).status).toBe("review");
    expect(failedChecks(await parseOf(sql, x)).some((n: string) => n.includes(COVERAGE))).toBe(true);
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    expect((await sql`select count(*)::int as n from transactions where file_id = ${x}`)[0]!.n).toBe(0);
  });

  test("PDF after the camt.053 of the same month: evidence only, in review", async () => {
    const { sql } = db();
    const owner = "camt-then-pdf";
    await parseFile(sql, await addFile(sql, owner, "2025-01.xml", "camt053", "application/xml", camtJan), extract);
    const pdf = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "camt-then-pdf");
    await parseFile(sql, pdf, extract, pdfParse(pdfStatement()));
    const p = await parseOf(sql, pdf);
    expect(p.status).toBe("review");
    expect(failedChecks(p)).toContain(COVERAGE);
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
  });

  test("a CSV (mapped upload) against camt.053 and PDF of the same month, in either order", async () => {
    const { sql } = db();
    const call = await routes(sql);
    // csv after camt
    const o1 = "csv-after-camt";
    expect((await call(o1, "PUT", "/csv-mappings", csvMapping)).status).toBe(200);
    await parseFile(sql, await addFile(sql, o1, "2025-01.xml", "camt053", "application/xml", camtJan), extract);
    const c1 = await addFile(sql, o1, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, c1, extract);
    expect((await parseOf(sql, c1)).status).toBe("review");
    expect(failedChecks(await parseOf(sql, c1)).some((n: string) => n.includes(COVERAGE))).toBe(true);
    expect(await counts(sql, o1)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    // camt after csv
    const o2 = "camt-after-csv";
    await call(o2, "PUT", "/csv-mappings", csvMapping);
    const c2 = await addFile(sql, o2, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, c2, extract);
    expect(await parseOf(sql, c2)).toMatchObject({ status: "ok", parser: "csv:Example Bank" });
    expect(await counts(sql, o2)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    const x2 = await addFile(sql, o2, "2025-01.xml", "camt053", "application/xml", camtJan);
    await parseFile(sql, x2, extract);
    expect((await parseOf(sql, x2)).status).toBe("review");
    expect(await counts(sql, o2)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    // csv after pdf, and pdf after csv
    const o3 = "csv-after-pdf";
    await call(o3, "PUT", "/csv-mappings", csvMapping);
    await parseFile(sql, await addFile(sql, o3, "konto.pdf", "rep", "application/pdf", "csv-after-pdf"), extract, pdfParse(pdfStatement()));
    const c3 = await addFile(sql, o3, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, c3, extract);
    expect((await parseOf(sql, c3)).status).toBe("review");
    expect(await counts(sql, o3)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    const o4 = "pdf-after-csv";
    await call(o4, "PUT", "/csv-mappings", csvMapping);
    await parseFile(sql, await addFile(sql, o4, "export.csv", "csv", "text/csv", csvJan), extract);
    const p4 = await addFile(sql, o4, "konto.pdf", "rep", "application/pdf", "pdf-after-csv");
    await parseFile(sql, p4, extract, pdfParse(pdfStatement()));
    expect((await parseOf(sql, p4)).status).toBe("review");
    expect(await counts(sql, o4)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
  });

  test("a CSV re-parse replaces its own bookings, and a deleted mapping keeps them", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "csv-reparse";
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    const id = await addFile(sql, owner, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, id, extract);
    await parseFile(sql, id, extract);
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    await call(owner, "DELETE", `/csv-mappings/${encodeURIComponent(csvMapping.name)}`);
    await parseFile(sql, id, extract);
    expect(await counts(sql, owner)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    expect((await parseOf(sql, id)).status).toBe("review");
  });

  test("a CSV without a mapping, or whose balances break, books nothing", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const owner = "csv-refused";
    const id = await addFile(sql, owner, "export.csv", "csv", "text/csv", csvJan);
    await parseFile(sql, id, extract);
    expect(await counts(sql, owner)).toEqual({ accounts: 0, statements: 0, transactions: 0 });
    await call(owner, "PUT", "/csv-mappings", csvMapping);
    const broken = await addFile(sql, owner, "broken.csv", "csv", "text/csv", csvJan.replace("Closing;805.25", "Closing;805.26"));
    await parseFile(sql, broken, extract);
    expect(await counts(sql, owner)).toEqual({ accounts: 0, statements: 0, transactions: 0 });
  });

  test("concurrent parses of two sources of one account cannot both book (advisory lock)", async () => {
    const { sql } = db();
    const owner = "race";
    const x = await addFile(sql, owner, "2025-01.xml", "camt053", "application/xml", camtJan);
    const p = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", "race");
    await Promise.all([parseFile(sql, x, extract), parseFile(sql, p, extract, pdfParse(pdfStatement()))]);
    expect((await counts(sql, owner)).statements).toBe(1);
    expect((await counts(sql, owner)).transactions).toBe(3);
  });

  test("a second owner never sees or collides with the first owner's bookings", async () => {
    const { sql } = db();
    const call = await routes(sql);
    const [a, b] = ["scope-a", "scope-b"] as const;
    for (const o of [a, b]) {
      await call(o, "PUT", "/csv-mappings", { ...csvMapping, name: `Bank of ${o}` });
      await parseFile(sql, await addFile(sql, o, "2025-01.xml", "camt053", "application/xml", camtJan), extract);
    }
    expect(await counts(sql, a)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    expect(await counts(sql, b)).toEqual({ accounts: 1, statements: 1, transactions: 3 });
    // The identical document of owner b was not treated as a duplicate or as covering a's period.
    expect((await sql`select count(distinct file_id)::int as n from transactions where household_id in (${hid(sql, a)}, ${hid(sql, b)})`)[0]!.n).toBe(2);
    expect((await call(a, "GET", "/csv-mappings")).json.mappings.map((m: CsvMapping) => m.name)).toEqual(["Bank of scope-a"]);
  });
});
