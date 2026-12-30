import { withCtx, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import { addFile, appOf, asOwner, hid, integration, ownerMiddleware, parseFile, routes } from "./int-support";
import type { Env } from "./identity";
import { fileRoutes } from "./routes/files";
import { SCAN_BLOCKED, SCAN_CHANGED, SCAN_CONFIRM, SCAN_REPLACE, SCAN_REPLACED } from "./scan";

// RFC 0009: statements read from a scan book only after a person confirms, and nothing is ever
// counted twice, whatever arrives first. Synthetic data only: MUSTER ANNA, Pizzeria Roma, example IBANs.
const IBAN = "CH9300762011623852957";
const IBAN2 = "CH5604835012345678009";
const pdf: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
const scanned = async (): Promise<Extracted> => ({ pdf, ocr: true });
const texted = async (): Promise<Extracted> => ({ pdf, ocr: false });

type T = [date: string, amount: number, text: string];
const DINNER: T = ["2025-01-10", -8000, "Zahlung Pizzeria Roma"];
const BACK: T = ["2025-01-12", 4000, "TWINT MUSTER ANNA"];
const COFFEE: T = ["2025-01-20", -500, "Kaffee"];
const JAN = [DINNER, BACK, COFFEE];
/** The same money, as OCR misreads the text. */
const MISREAD: T[] = [["2025-01-10", -8000, "Zah1ung Pizzeria Rorna"], ["2025-01-12", 4000, "TWINT MUSTER ANNA"], ["2025-01-20", -500, "Kaffec"]];

interface Over {
  account?: string;
  start?: string;
  end?: string;
  opening?: number;
  kind?: "account" | "card";
}
const doc = (txns: T[], o: Over = {}) => {
  const opening = o.opening ?? 100000;
  return {
    kind: o.kind ?? "account",
    account: o.account ?? IBAN,
    reconciled: true,
    checks: [{ name: "opening + bookings = closing", ok: true, expected: 0, actual: 0, kind: "total" }],
    opening,
    closing: opening + txns.reduce((n, t) => n + t[1], 0),
    periodStart: o.start ?? "2025-01-01",
    periodEnd: o.end ?? "2025-01-31",
    txns: txns.map(([date, amount, text]) => ({ date, amount, text, details: [], boxes: [] })),
  } as unknown as ParsedDoc;
};
const FEB: T[] = [["2025-02-03", -1000, "Zahlung Kino"]];
const february = (opening: number) => ({ start: "2025-02-01", end: "2025-02-28", opening });
/** What January closes with. */
const AFTER_JAN = 100000 - 8000 + 4000 - 500;

integration("statements from scans", (database) => {
  const sql = () => database().sql;
  const file = (owner: string, name: string, kind = "rep", mime = "application/pdf") => addFile(sql(), owner, name, kind, mime, owner + name);
  const scan = (id: string, d: ParsedDoc) => parseFile(sql(), id, scanned, () => d);
  const original = (id: string, d: ParsedDoc) => parseFile(sql(), id, texted, () => d);
  const http = async (owner: string, method: string, path: string, body?: unknown) => {
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql()));
    app.route("/v1", fileRoutes());
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const current = async (id: string) => (await sql()`select status, checks, summary, error from parses where file_id = ${id} and current`)[0]!;
  const failed = async (id: string) => ((await current(id)).checks as { name: string; ok: boolean }[]).filter((c) => !c.ok).map((c) => c.name);
  const confirm = async (owner: string, id: string, newAccount = true) => http(owner, "POST", `/files/${id}/confirm-scan`, { hash: (await current(id)).summary.scan?.hash, newAccount });
  /** Read a scan, confirm it, and let the worker read it again. */
  const book = async (owner: string, id: string, d: ParsedDoc) => {
    await scan(id, d);
    expect((await confirm(owner, id)).status).toBe(200);
    await scan(id, d);
  };
  const queued = async () => (await sql()`select payload->>'fileId' as f from jobs where kind = 'parse' order by id`).map((r) => r.f as string);
  /** A text PDF over a scan: held, then confirmed by the person, then read by the worker with that confirmation. */
  const replacing = async (owner: string, id: string, d: ParsedDoc) => {
    await original(id, d);
    const scans = (await current(id)).summary.replaces as string[];
    expect(scans.length).toBeGreaterThan(0);
    await sql()`delete from jobs`;
    expect((await http(owner, "POST", `/files/${id}/replace-scans`, { scans })).status).toBe(200);
    const [j] = await sql()`select payload from jobs where payload->>'fileId' = ${id}`;
    await parseFile(sql(), id, texted, () => d, { replace: j!.payload.replace });
  };
  const rows = async (owner: string) =>
    (await sql()`select booking_date::text as d, amount::int as a from transactions where household_id = ${hid(sql(), owner)} order by booking_date, amount`).map((r) => `${r.d} ${r.a}`);
  const once = (txns: T[]) => txns.map((t) => `${t[0]} ${t[1]}`).sort();
  const statementsOf = async (owner: string) => (await sql()`select file_id, via_ocr from statements where household_id = ${hid(sql(), owner)} order by period_start`).map((r) => ({ ...r }));
  const idOf = async (owner: string, date: string) => (await sql()`select id from transactions where household_id = ${hid(sql(), owner)} and booking_date = ${date}`)[0]!.id as string;

  test("an unconfirmed scan books nothing and shows what was read; a confirmed one books once", async () => {
    const id = await file("s-book", "scan.pdf");
    await scan(id, doc(MISREAD));
    expect(await rows("s-book")).toEqual([]);
    const p = await current(id);
    expect(p).toMatchObject({ status: "review", error: SCAN_CONFIRM, summary: { ocr: true, count: 0, scan: { bookable: true, booked: false, newAccount: true } } });
    expect(p.summary.scan.lines.length).toBe(3);
    // The number is new: it has to be confirmed as such, and the hash must be the one shown.
    expect((await confirm("s-book", id, false)).json.code).toBe("new_account");
    expect((await http("s-book", "POST", `/files/${id}/confirm-scan`, { hash: "0".repeat(64), newAccount: true })).json.code).toBe("changed");
    await book("s-book", id, doc(MISREAD));
    expect(await rows("s-book")).toEqual(once(JAN));
    expect(await statementsOf("s-book")).toEqual([{ file_id: id, via_ocr: true }]);
    expect(await current(id)).toMatchObject({ status: "ok", error: null, summary: { count: 3, scan: { booked: true } } });
    await scan(id, doc(MISREAD)); // reparse, same reading
    expect(await rows("s-book")).toEqual(once(JAN));
    expect((await confirm("s-book", id)).status).toBe(409);
  });

  test("a confirmed scan in another currency books into that account; a francs confirmation does not cover it", async () => {
    const eur = () => {
      const d = doc(JAN) as unknown as { txns: object[] };
      return { ...d, currency: "EUR", txns: d.txns.map((t) => ({ ...t, currency: "EUR" })) } as unknown as ParsedDoc;
    };
    const id = await file("s-eur", "scan.pdf");
    await scan(id, doc(JAN));
    expect((await confirm("s-eur", id)).status).toBe(200);
    await scan(id, eur());
    expect(await rows("s-eur")).toEqual([]);
    expect((await current(id)).summary).toMatchObject({ currency: "EUR", scan: { booked: false } });
    await book("s-eur", id, eur());
    expect(await rows("s-eur")).toEqual(once(JAN));
    expect([...(await sql()`select currency from accounts where household_id = ${hid(sql(), "s-eur")}`)]).toEqual([{ currency: "EUR" }]);
  });

  test("a scan holding several currencies is not booked", async () => {
    const d = { ...(doc(JAN) as object), others: [{ ...(doc([COFFEE]) as object), currency: "EUR" }] } as unknown as ParsedDoc;
    const id = await file("s-multi", "scan.pdf");
    await scan(id, d);
    expect(await failed(id)).toContain("a scan with one currency (upload the original to book several)");
    expect((await current(id)).summary.scan.bookable).toBe(false);
    expect(await rows("s-multi")).toEqual([]);
  });

  const inCurrency = (currency: string, d: ParsedDoc) => {
    const x = d as unknown as { txns: object[] };
    return { ...x, currency, txns: x.txns.map((t) => ({ ...t, currency })) } as unknown as ParsedDoc;
  };
  /** A section the document lists and never used. */
  const unused = (currency: string) => ({ ...(doc([], { opening: 0 }) as object), currency, coverageOnly: true });
  const accountsOf = async (owner: string) => (await sql()`select currency from accounts where household_id = ${hid(sql(), owner)} order by currency`).map((r) => r.currency as string);
  const coverageRows = async (owner: string, currency: string) =>
    (await sql()`select s.via_ocr from statements s join accounts a on a.id = s.account_id where s.household_id = ${hid(sql(), owner)} and a.currency = ${currency} and s.opening = 0 and s.closing = 0`).map((r) => r.via_ocr as boolean);

  test("an empty coverage statement does not block a scan of its period", async () => {
    const owner = "s-cover";
    await original(await file(owner, "eur-old.pdf"), inCurrency("EUR", doc([], { start: "2024-12-01", end: "2024-12-31" })));
    await original(await file(owner, "year.pdf"), { ...(doc(JAN) as object), others: [unused("EUR")] } as unknown as ParsedDoc);
    expect(await coverageRows(owner, "EUR")).toEqual([false]);
    const id = await file(owner, "scan.pdf");
    await book(owner, id, inCurrency("EUR", doc([COFFEE])));
    expect((await current(id)).status).toBe("ok");
  });

  test("a confirmed scan records its unused currencies, on an account opened before or after", async () => {
    const owner = "s-empty";
    const d = { ...(doc(JAN) as object), others: [unused("EUR")] } as unknown as ParsedDoc;
    const id = await file(owner, "scan.pdf");
    await scan(id, d);
    expect((await current(id)).summary.empty).toBeUndefined();
    await book(owner, id, d);
    expect((await current(id)).summary.empty).toMatchObject([{ currency: "EUR" }]);
    expect(await accountsOf(owner)).toEqual(["CHF"]);
    await original(await file(owner, "eur.pdf"), inCurrency("EUR", doc([], { start: "2024-12-01", end: "2024-12-31" })));
    expect(await coverageRows(owner, "EUR")).toEqual([true]);
    await scan(id, d);
    expect(await coverageRows(owner, "EUR")).toEqual([true]);
  });

  test("a scan whose only used currency is not the franc section books that one", async () => {
    const owner = "s-only-eur";
    const d = { ...unused("CHF"), currency: undefined, checks: (doc(JAN) as unknown as { checks: object[] }).checks, others: [{ ...(inCurrency("EUR", doc(JAN)) as object), checks: [] }] } as unknown as ParsedDoc;
    const id = await file(owner, "scan.pdf");
    await book(owner, id, d);
    expect(await rows(owner)).toEqual(once(JAN));
    expect(await accountsOf(owner)).toEqual(["EUR"]);
    expect((await current(id)).summary).toMatchObject({ currency: "EUR", opening: 100000 });
  });

  test("a changed reading (amount errors that cancel) returns to review and books nothing", async () => {
    const id = await file("s-changed", "scan.pdf");
    await book("s-changed", id, doc(JAN));
    const cancelling: T[] = [["2025-01-10", -8100, DINNER[2]], ["2025-01-12", 4100, BACK[2]], COFFEE];
    await scan(id, doc(cancelling));
    expect(await rows("s-changed")).toEqual([]);
    expect(await current(id)).toMatchObject({ status: "review", error: SCAN_CHANGED });
    // The refused confirmation is gone: the old reading does not come back unasked.
    expect((await sql()`select ocr_confirmed from files where id = ${id}`)[0]!.ocr_confirmed).toBeNull();
    await scan(id, doc(JAN));
    expect(await rows("s-changed")).toEqual([]);
  });

  test("a reparse keeps a hand-set category", async () => {
    const id = await file("s-keep", "scan.pdf");
    await book("s-keep", id, doc(JAN));
    await sql()`update transactions set category_id = 'food.restaurants', category_source = 'user' where file_id = ${id} and booking_date = '2025-01-10'`;
    await scan(id, doc(JAN));
    expect((await sql()`select category_source from transactions where file_id = ${id} and booking_date = '2025-01-10'`)[0]!.category_source).toBe("user");
  });

  test("scan then original: the original replaces it, each booking exactly once, hand-set data moves", async () => {
    const owner = "s-then-o";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(MISREAD));
    const call = await routes(sql());
    const dinner = await idOf(owner, "2025-01-10");
    expect((await call(owner, "POST", `/transactions/${dinner}/category`, { category: "food.restaurants" })).status).toBe(200);
    expect((await call(owner, "POST", `/transactions/${dinner}/reimbursements`, { incomeId: await idOf(owner, "2025-01-12") })).status).toBe(200);
    const o = await file(owner, "konto.pdf");
    await replacing(owner, o, doc(JAN));
    expect(await rows(owner)).toEqual(once(JAN));
    expect(await statementsOf(owner)).toEqual([{ file_id: o, via_ocr: false }]);
    expect((await sql()`select text, category_id, category_source from transactions where file_id = ${o} and booking_date = '2025-01-10'`)[0]).toMatchObject({ text: DINNER[2], category_id: "food.restaurants", category_source: "user" } as never);
    expect((await sql()`select e.file_id as e, i.file_id as i from reimbursements r join transactions e on e.id = r.expense_id join transactions i on i.id = r.income_id where r.household_id = ${hid(sql(), owner)}`).map((r) => ({ ...r }))).toEqual([{ e: o, i: o }]);
    expect((await current(o)).summary.unmoved).toBeUndefined();
    expect(await current(s)).toMatchObject({ status: "review", error: SCAN_REPLACED, summary: { replacedBy: o, count: 0 } });
    expect((await sql()`select ocr_confirmed from files where id = ${s}`)[0]!.ocr_confirmed).toBeNull();
    // Neither a reparse of the scan nor of the original changes anything.
    await scan(s, doc(MISREAD));
    await original(o, doc(JAN));
    expect(await rows(owner)).toEqual(once(JAN));
    expect((await confirm(owner, s)).status).toBe(409);
  });

  test("what date and amount cannot place is listed, and stays listed after a reparse", async () => {
    const owner = "s-unmoved";
    const twins: T[] = [COFFEE, COFFEE];
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(twins));
    await sql()`update transactions set category_id = 'food.restaurants', category_source = 'user' where id = (select id from transactions where file_id = ${s} limit 1)`;
    const o = await file(owner, "konto.pdf");
    await replacing(owner, o, doc(twins));
    await original(o, doc(twins));
    expect(await rows(owner)).toEqual(once(twins));
    expect((await current(o)).summary.unmoved).toEqual([{ date: "2025-01-20", amount: -500, text: "kaffee", what: "category" }]);
    expect((await sql()`select count(*)::int as n from transactions where file_id = ${o} and category_source = 'user'`)[0]!.n).toBe(0);
  });

  test("original then scan: the scan books nothing twice, and a misread date is refused", async () => {
    const owner = "o-then-s";
    const o = await file(owner, "konto.pdf");
    await original(o, doc(JAN));
    const s = await file(owner, "scan.pdf");
    await scan(s, doc(MISREAD));
    expect(await current(s)).toMatchObject({ status: "review", error: SCAN_CONFIRM, summary: { scan: { bookable: true } } });
    await book(owner, s, doc(MISREAD));
    expect(await rows(owner)).toEqual(once(JAN));
    // The original keeps its own wording, and reading it again asks for nothing.
    await original(o, doc(JAN));
    expect(await current(o)).toMatchObject({ status: "ok" });
    expect((await sql()`select distinct file_id from transactions where household_id = ${hid(sql(), owner)}`).map((r) => r.file_id)).toEqual([o]);

    const other = await file(owner, "misdated.pdf");
    await scan(other, doc([MISREAD[0]!, MISREAD[1]!, ["2025-01-21", -500, "Kaffee"]]));
    expect(await current(other)).toMatchObject({ status: "review", error: SCAN_BLOCKED, summary: { scan: { bookable: false } } });
    expect((await confirm(owner, other)).status).toBe(409);
    expect(await rows(owner)).toEqual(once(JAN));
  });

  test("confirmed first, original arrives before the worker: still once", async () => {
    const owner = "s-race";
    const s = await file(owner, "scan.pdf");
    await scan(s, doc(MISREAD));
    await confirm(owner, s);
    const o = await file(owner, "konto.pdf");
    await original(o, doc(JAN));
    await scan(s, doc(MISREAD));
    expect(await rows(owner)).toEqual(once(JAN));
  });

  test("scan and original parsed at the same time: once", async () => {
    for (const owner of ["s-conc-1", "s-conc-2", "s-conc-3"]) {
      const s = await file(owner, "scan.pdf");
      await scan(s, doc(MISREAD));
      await confirm(owner, s);
      const o = await file(owner, "konto.pdf");
      await Promise.all([scan(s, doc(MISREAD)), original(o, doc(JAN))]);
      expect(await rows(owner)).toEqual(once(JAN));
    }
  });

  test("a receipt split on a scanned booking moves to the original that replaces it", async () => {
    const owner = "s-receipt";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    const photo = await file(owner, "beleg.png", "receipt", "image/png");
    await sql()`insert into receipts (household_id, file_id, transaction_id, account_id, status, total, provider, model, prompt_version)
      select household_id, ${photo}, id, account_id, 'applied', -amount, 'p', 'm', 'v' from transactions where file_id = ${s} and booking_date = '2025-01-10'`;
    const o = await file(owner, "konto.pdf");
    await replacing(owner, o, doc(JAN));
    const [r] = await sql()`select t.file_id, r.status from receipts r join transactions t on t.id = r.transaction_id where r.file_id = ${photo}`;
    expect({ ...r }).toEqual({ file_id: o, status: "applied" });
    expect((await sql()`select count(*)::int as n from reparse_carry where household_id = ${hid(sql(), owner)}`)[0]!.n).toBe(0);
  });

  test("two scans of one month, also concurrently: each booking once", async () => {
    const owner = "s-two";
    const a = await file(owner, "a.jpg", "rep", "image/jpeg");
    const b = await file(owner, "b.jpg", "rep", "image/jpeg");
    await scan(a, doc(JAN));
    await scan(b, doc(MISREAD));
    await confirm(owner, a);
    await confirm(owner, b);
    await Promise.all([scan(a, doc(JAN)), scan(b, doc(MISREAD))]);
    expect(await rows(owner)).toEqual(once(JAN));
    expect((await statementsOf(owner)).length).toBe(2);
  });

  test("two scans that contradict each other where they overlap: the second is refused", async () => {
    const owner = "s-partial-scans";
    const a = await file(owner, "a.pdf");
    const b = await file(owner, "b.pdf");
    await book(owner, a, doc(JAN));
    await scan(b, doc([["2025-02-05", -100, "Kino"]], { start: "2025-01-15", end: "2025-02-14", opening: AFTER_JAN }));
    expect(await failed(b)).toContain("no booking another document shows is missing from this document");
    expect(await rows(owner)).toEqual(once(JAN));
  });

  test("an original that contradicts a scan goes to review; removing the scan's bookings lets it book", async () => {
    const owner = "s-partial";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    await sql()`update transactions set category_id = 'food.restaurants', category_source = 'user' where file_id = ${s} and booking_date = '2025-01-10'`;
    const wide = [DINNER, BACK, ["2025-02-02", -1000, "Zahlung Kino"] as T];
    const half = { start: "2025-01-02", end: "2025-02-15" };
    const o = await file(owner, "konto.pdf");
    await original(o, doc(wide, half));
    expect(await rows(owner)).toEqual(once(JAN));
    expect(await current(o)).toMatchObject({ status: "review", summary: { blockedBy: [s] } });
    expect(await failed(o)).toEqual(["no booking another document shows is missing from this document", "end-of-day balances agree with other documents"]);
    await sql()`delete from jobs`;
    expect((await http(owner, "POST", `/files/${s}/unbook-scan`)).status).toBe(200);
    expect(await queued()).toEqual([s]);
    await scan(s, doc(JAN));
    expect(await queued()).toEqual([s, o]);
    await original(o, doc(wide, half));
    expect(await rows(owner)).toEqual(once(wide));
    expect(await statementsOf(owner)).toEqual([{ file_id: o, via_ocr: false }]);
    // The category set aside when the scan was removed found its booking.
    expect((await sql()`select category_source from transactions where file_id = ${o} and booking_date = '2025-01-10'`)[0]!.category_source).toBe("user");
  });

  test("a camt.053 original covering a scan replaces it", async () => {
    const owner = "s-camt";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc([["2025-01-10", -4275, "Pizzeria Rorna"]]));
    const bal = (cd: string, amt: string, dt: string) => `<Bal><Tp><CdOrPrtry><Cd>${cd}</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${dt}</Dt></Dt></Bal>`;
    const entry = `<Ntry><Amt Ccy="CHF">42.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2025-01-10</Dt></BookgDt><ValDt><Dt>2025-01-10</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Pizzeria Roma</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr><Stmt><Id>S</Id><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct>${bal("OPBD", "1000.00", "2025-01-01")}${entry}${bal("CLBD", "957.25", "2025-01-31")}</Stmt></BkToCstmrStmt></Document>`;
    const o = await addFile(sql(), owner, "jan.xml", "camt053", "application/xml", xml);
    await parseFile(sql(), o);
    expect(await rows(owner)).toEqual(["2025-01-10 -4275"]);
    expect(await statementsOf(owner)).toEqual([{ file_id: o, via_ocr: false }]);
  });

  test("an original that does not reconcile replaces nothing", async () => {
    const owner = "s-bad-original";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    const o = await file(owner, "konto.pdf");
    await original(o, { ...doc(JAN), reconciled: false } as ParsedDoc);
    expect(await statementsOf(owner)).toEqual([{ file_id: s, via_ocr: true }]);
    expect(await rows(owner)).toEqual(once(JAN));
  });

  test("adjacent months must chain; a gap is allowed and shown", async () => {
    const owner = "s-adjacent";
    const jan = await file(owner, "jan.pdf");
    await original(jan, doc(JAN));
    const wrong = await file(owner, "wrong.pdf");
    await scan(wrong, doc(FEB, february(AFTER_JAN + 100)));
    expect(await failed(wrong)).toEqual(["opening balance equals the closing balance of the statement before"]);
    const feb = await file(owner, "feb.pdf");
    await book(owner, feb, doc(FEB, february(AFTER_JAN)));
    expect(await rows(owner)).toEqual(once([...JAN, ...FEB]));
    const may = await file(owner, "may.pdf");
    await scan(may, doc([["2025-05-02", -100, "Kiosk"]], { start: "2025-05-01", end: "2025-05-31", opening: 1000 }));
    expect((await current(may)).summary.scan).toMatchObject({ bookable: true, newAccount: false, gapBefore: "2025-02-28" });
    // A scan between two stored months must chain on both sides.
    const before = await file(owner, "dec.pdf");
    await scan(before, doc([["2024-12-02", -100, "Kiosk"]], { start: "2024-12-01", end: "2024-12-31", opening: 100000 }));
    expect(await failed(before)).toEqual(["closing balance equals the opening balance of the statement after"]);
  });

  test("a misread IBAN, a booking outside the period and a card bill never book", async () => {
    const owner = "s-never";
    const iban = await file(owner, "iban.pdf");
    await scan(iban, doc(JAN, { account: IBAN.slice(0, -1) + "8" }));
    expect(await failed(iban)).toEqual(["a valid IBAN"]);
    const outside = await file(owner, "outside.pdf");
    await scan(outside, doc([["2025-03-10", -100, "Kiosk"]]));
    expect(await failed(outside)).toEqual(["every booking is dated inside the period"]);
    const card = await file(owner, "card.pdf", "kk");
    await scan(card, doc(JAN, { kind: "card" }));
    expect((await current(card)).summary.scan).toBeUndefined();
    for (const id of [iban, outside, card]) expect((await confirm(owner, id)).status).toBe(409);
    expect(await rows(owner)).toEqual([]);
  });

  test("private accounts: another member's scan or original neither sees nor changes them", async () => {
    const anna = await asOwner(sql(), "s-priv");
    const ben = await asOwner(sql(), "s-priv-ben");
    await sql()`insert into memberships (household_id, user_id, role) values (${anna.householdId}, ${ben.userId}, 'member') on conflict do nothing`;
    const s = await file("s-priv", "scan.pdf");
    await sql()`update files set private_to = ${anna.userId}, uploaded_by = ${anna.userId} where id = ${s}`;
    await book("s-priv", s, doc(MISREAD, { account: IBAN2 }));
    expect((await sql()`select distinct private_to from transactions where file_id = ${s}`).map((r) => r.private_to)).toEqual([anna.userId]);
    // Ben's original into Anna's private account is refused and deletes nothing.
    const o = await file("s-priv", "ben.pdf");
    await sql()`update files set uploaded_by = ${ben.userId} where id = ${o}`;
    await original(o, doc(JAN, { account: IBAN2 }));
    expect(await statementsOf("s-priv")).toEqual([{ file_id: s, via_ocr: true }]);
    // Ben's scan of it keeps no line of the reading.
    const bs = await file("s-priv", "bens-scan.pdf");
    await sql()`update files set uploaded_by = ${ben.userId} where id = ${bs}`;
    await scan(bs, doc(FEB, { account: IBAN2, ...february(AFTER_JAN) }));
    const p = await current(bs);
    expect(p.summary).toEqual({ kind: "account", ocr: true, count: 0, readAccount: IBAN2 });
    expect(await failed(bs)).toEqual(["this account number is already registered in your household"]);
    // Anna's own original replaces her scan, and it stays private.
    const mine = await file("s-priv", "mine.pdf");
    await sql()`update files set private_to = ${anna.userId}, uploaded_by = ${anna.userId} where id = ${mine}`;
    await replacing("s-priv", mine, doc(JAN, { account: IBAN2 }));
    expect(await rows("s-priv")).toEqual(once(JAN));
    expect((await sql()`select distinct private_to from transactions where file_id = ${mine}`).map((r) => r.private_to)).toEqual([anna.userId]);
  });

  test("an account that became private to the uploader cannot be booked into by another member's confirmation", async () => {
    const anna = await asOwner(sql(), "s-priv2");
    const s = await file("s-priv2", "scan.pdf");
    await sql()`update files set uploaded_by = ${anna.userId} where id = ${s}`;
    await scan(s, doc(JAN));
    const hash = (await current(s)).summary.scan.hash;
    await sql()`insert into accounts (household_id, private_to, kind, number) values (${anna.householdId}, ${anna.userId}, 'account', ${IBAN})`;
    // Confirmed by somebody else (as if they saw it before the account was made private).
    await sql()`update files set ocr_confirmed = ${`${hash}:${crypto.randomUUID()}:new`} where id = ${s}`;
    await scan(s, doc(JAN));
    expect(await rows("s-priv2")).toEqual([]);
  });

  test("a file another member cannot see cannot be confirmed or removed by them", async () => {
    const anna = await asOwner(sql(), "s-priv3");
    const s = await file("s-priv3", "scan.pdf");
    await sql()`update files set private_to = ${anna.userId}, uploaded_by = ${anna.userId} where id = ${s}`;
    await book("s-priv3", s, doc(JAN));
    for (const path of ["confirm-scan", "unbook-scan"]) expect((await http("s-stranger", "POST", `/files/${s}/${path}`, {})).status).toBe(404);
    expect(await rows("s-priv3")).toEqual(once(JAN));
  });

  test("read scans again queues review documents only, books nothing, and leaves text documents alone", async () => {
    const owner = "s-again";
    const image = await file(owner, "photo.jpg", "rep", "image/jpeg");
    const text = await file(owner, "text.pdf", "dep");
    await parseFile(sql(), image, async () => ({ pdf: { pages: [], words: [] }, ocr: false, note: "image; OCR engine not available" }));
    await parseFile(sql(), text, texted, () => undefined);
    await sql()`delete from jobs`;
    expect((await http(owner, "POST", "/files/read-scans")).json.queued).toBe(2);
    expect((await sql()`select payload->>'scansOnly' as s from jobs`).map((r) => r.s)).toEqual(["true", "true"]);
    await parseFile(sql(), text, texted, () => doc(JAN), { scansOnly: true });
    expect(await rows(owner)).toEqual([]);
    await parseFile(sql(), image, scanned, () => doc(JAN), { scansOnly: true });
    expect(await rows(owner)).toEqual([]);
    expect(await current(image)).toMatchObject({ error: SCAN_CONFIRM });
  });

  test("a text PDF never replaces a scan unasked", async () => {
    const owner = "s-hold";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    const o = await file(owner, "searchable.pdf");
    await original(o, doc(MISREAD));
    await original(o, doc(MISREAD));
    expect(await statementsOf(owner)).toEqual([{ file_id: s, via_ocr: true }]);
    expect(await rows(owner)).toEqual(once(JAN));
    expect(await current(o)).toMatchObject({ status: "review", error: SCAN_REPLACE, summary: { replaces: [s] } });
    expect((await http(owner, "POST", `/files/${o}/replace-scans`, { scans: [] })).json.code).toBe("changed");
    expect((await http("s-stranger2", "POST", `/files/${o}/replace-scans`, { scans: [s] })).status).toBe(404);
    // A confirmation for other scans than the ones it would delete does nothing.
    await parseFile(sql(), o, texted, () => doc(MISREAD), { replace: { scans: [crypto.randomUUID()], userId: (await asOwner(sql(), owner)).userId } });
    expect(await statementsOf(owner)).toEqual([{ file_id: s, via_ocr: true }]);
  });

  test("an original waiting for a scan is read again whenever the scan's bookings go", async () => {
    const owner = "s-requeue";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    const o = await file(owner, "konto.pdf");
    await original(o, doc(JAN));
    // Read again with the same result: nothing to wake.
    await sql()`delete from jobs`;
    await scan(s, doc(JAN));
    expect(await queued()).toEqual([]);
    await scan(s, doc([DINNER])); // a changed reading returns the scan to review
    expect(await queued()).toEqual([o]);
    await sql()`delete from jobs`;
    await book(owner, s, doc(JAN));
    await original(o, doc(JAN));
    await sql()`delete from jobs`;
    await sql()`delete from statements where file_id = ${s}`; // any other path, outside a parse
    expect(await queued()).toEqual([]); // no household context: nothing is woken for anybody
    await sql()`delete from transactions where file_id = ${s}`;
    await sql()`update files set ocr_confirmed = null where id = ${s}`;
    await book(owner, s, doc(JAN));
    await original(o, doc(JAN));
    await sql()`delete from jobs`;
    const { householdId, userId } = await asOwner(sql(), owner);
    await withCtx(appOf(sql()), { householdId, userId }, async (tx) => {
      await tx`delete from transactions where file_id = ${s}`;
      await tx`delete from statements where file_id = ${s}`;
    });
    expect(await queued()).toEqual([o]);
  });

  test("a camt or CSV original dated from its bookings still replaces the scan it covers", async () => {
    // A camt.053 (or CSV) period runs from the first to the last booking, inside the scan's month.
    const inner = { start: "2025-01-10", end: "2025-01-20" };
    const camt = async (owner: string, d: ParsedDoc) => {
      const id = await file(owner, "jan.xml");
      await original(id, d);
      return id;
    };
    // Same bookings by date and amount, whatever the balances of the export say.
    let s = await file("s-derived", "scan.pdf");
    await book("s-derived", s, doc(MISREAD));
    let o = await camt("s-derived", doc(JAN, { ...inner, opening: 5 }));
    expect((await current(o)).summary.replaces).toEqual([s]);
    // Same balances and every scanned booking inside the period (an amount the scan misread and that cancels).
    s = await file("s-derived2", "scan.pdf");
    await book("s-derived2", s, doc([["2025-01-10", -8100, "x"], ["2025-01-12", 4100, "y"], COFFEE]));
    o = await camt("s-derived2", doc(JAN, inner));
    expect((await current(o)).summary.replaces).toEqual([s]);
    // Neither: a booking of the scan lies outside the export. The export books, the scan stays.
    s = await file("s-derived3", "scan.pdf");
    await book("s-derived3", s, doc(JAN));
    o = await camt("s-derived3", doc([DINNER, BACK], { start: "2025-01-10", end: "2025-01-12" }));
    expect(await current(o)).toMatchObject({ status: "ok" });
    expect(await rows("s-derived3")).toEqual(once(JAN));
  });

  test("a CSV export dated from its bookings replaces the scan, once", async () => {
    const owner = "s-csv";
    const { householdId } = await asOwner(sql(), owner);
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc([["2025-01-05", -500, "Kaffec"]]));
    const mapping = { name: "Example Bank", account: IBAN, accountAnchor: { line: 0, column: 2 }, delimiter: ";", skipLines: 2, openingBalance: { line: 0, column: 1 }, closingBalance: { line: 1, column: 1 }, columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" }, dateFormat: "DD.MM.YYYY", number: { thousands: "'", decimal: "." }, sign: "signed", order: "oldest-first" };
    await sql()`insert into settings (household_id, key, value) values (${householdId}, 'csv_mappings', ${sql().json([mapping])})`;
    const o = await addFile(sql(), owner, "jan.csv", "csv", "text/csv", [`Opening;1'000.00;${IBAN}`, "Closing;995.00", "Date;Text;Amount;Balance", "05.01.2025;Kaffee;-5.00;995.00"].join("\n"));
    await parseFile(sql(), o);
    expect(await statementsOf(owner)).toEqual([{ file_id: o, via_ocr: false }]);
    expect(await rows(owner)).toEqual(["2025-01-05 -500"]);
  });

  test("a booked scan read the same again keeps its bookings, whatever arrived since", async () => {
    const owner = "s-rebook";
    const jan = await file(owner, "jan.pdf");
    await book(owner, jan, doc(JAN));
    const feb = await file(owner, "feb.pdf");
    await original(feb, doc(FEB, february(AFTER_JAN + 999))); // does not chain with the scan
    await scan(jan, doc(JAN));
    expect(await rows(owner)).toEqual(once([...JAN, ...FEB]));
    expect(await current(jan)).toMatchObject({ status: "ok", summary: { count: 3 } });
  });

  test("a refused confirmation is cleared", async () => {
    const owner = "s-refused";
    const s = await file(owner, "scan.pdf");
    await scan(s, doc(JAN));
    await confirm(owner, s);
    const o = await file(owner, "konto.pdf");
    await original(o, doc([...JAN, ["2025-01-25", -100, "Kiosk"]]));
    await scan(s, doc(JAN));
    expect((await sql()`select ocr_confirmed from files where id = ${s}`)[0]!.ocr_confirmed).toBeNull();
    // Also when the parser cannot read it at all.
    await sql()`update files set ocr_confirmed = ${`${"0".repeat(64)}:${crypto.randomUUID()}:`} where id = ${s}`;
    await parseFile(sql(), s, scanned, () => undefined);
    expect((await sql()`select ocr_confirmed from files where id = ${s}`)[0]!.ocr_confirmed).toBeNull();
  });

  test("read scans again keeps what replaced a scan", async () => {
    const owner = "s-replaced-again";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    const o = await file(owner, "konto.pdf");
    await replacing(owner, o, doc(JAN));
    await parseFile(sql(), s, scanned, () => doc(JAN), { scansOnly: true });
    await parseFile(sql(), s, async () => ({ pdf: { pages: [], words: [] }, ocr: false, note: "OCR engine not available" }), undefined, { scansOnly: true });
    await parseFile(sql(), s, scanned, () => doc(JAN), { scansOnly: true });
    expect(await current(s)).toMatchObject({ status: "review", error: SCAN_REPLACED, summary: { replacedBy: o } });
    expect(await rows(owner)).toEqual(once(JAN));
  });

  test("a confirmed scan keeps its bookings when it cannot be read this time", async () => {
    const owner = "s-noocr";
    const s = await file(owner, "scan.pdf");
    await book(owner, s, doc(JAN));
    await expect(parseFile(sql(), s, async () => ({ pdf: { pages: [], words: [] }, ocr: false, note: "OCR failed: deadline" }))).rejects.toThrow("OCR failed");
    expect(await rows(owner)).toEqual(once(JAN));
  });
});
