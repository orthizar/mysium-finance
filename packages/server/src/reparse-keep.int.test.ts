import { db, withCtx, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";

import { addFile, appOf, asOwner, hid, integration, parseFile, routes } from "./int-support";

// What a person entered (a hand-set category, a payback link) survives a re-parse, and never lands on
// another booking. Synthetic data only: MUSTER ANNA, Pizzeria Roma, example IBAN.
const IBAN = "CH9300762011623852957";
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] }, ocr: false });

type T = [date: string, amount: number, text: string, details?: string[]];
const doc = (txns: T[], over: Record<string, unknown> = {}) =>
  ({
    kind: "account",
    account: IBAN,
    reconciled: true,
    checks: [{ name: "totals", ok: true, expected: 0, actual: 0 }],
    opening: 100000,
    closing: 100000 + txns.reduce((n, t) => n + t[1], 0),
    periodStart: "2025-01-01",
    periodEnd: "2025-01-31",
    txns: txns.map(([date, amount, text, details = []]) => ({ date, amount, text, details, boxes: [] })),
    ...over,
  }) as unknown as ParsedDoc;

const DINNER: T = ["2025-01-10", -8000, "Zahlung Pizzeria Roma"];
const BACK: T = ["2025-01-12", 4000, "TWINT MUSTER ANNA"];
const COFFEE: T = ["2025-01-05", -500, "Kaffee"];

integration("re-parse keeps what a person entered", (database) => {
  const sql = () => database().sql;
  const file = async (owner: string, name = "konto.pdf") => addFile(sql(), owner, name, "rep", "application/pdf", owner + name);
  const parse = (id: string, d: ParsedDoc) => parseFile(sql(), id, extract, () => d);
  /** The stored rows came from an older parser: what the next parse reads differently is its doing. */
  const older = (id: string) => sql()`update parses set parser_version = 'older' where file_id = ${id} and current`;
  const unlink = async (owner: string, income: string) => expect((await (await routes(sql()))(owner, "DELETE", `/reimbursements/${income}`)).status).toBe(200);
  const rows = (owner: string) => sql()`select id, text, details, amount::int as amount, dedupe_key as key, category_id as cat, category_source as src, file_id from transactions where household_id = ${hid(sql(), owner)} order by booking_date, dedupe_key`;
  const links = async (owner: string) =>
    (await sql()`select e.text as expense, i.text as income from reimbursements r join transactions e on e.id = r.expense_id join transactions i on i.id = r.income_id where r.household_id = ${hid(sql(), owner)}`).map((r) => `${r.expense} <- ${r.income}`);
  const categorised = async (owner: string) => (await rows(owner)).filter((r) => r.src === "user").map((r) => `${r.text}: ${r.cat}`);
  const carried = async (owner: string) => (await sql()`select count(*)::int as n from reparse_carry where household_id = ${hid(sql(), owner)}`)[0]!.n as number;
  const idOf = async (owner: string, text: string, nth = 0) => (await rows(owner)).filter((r) => r.text === text)[nth]!.id as string;
  const setCategory = async (owner: string, id: string, category = "food.restaurants") => expect((await (await routes(sql()))(owner, "POST", `/transactions/${id}/category`, { category })).status).toBe(200);
  const link = async (owner: string, expense: string, income: string) => expect((await (await routes(sql()))(owner, "POST", `/transactions/${expense}/reimbursements`, { incomeId: income })).status).toBe(200);

  /** One file with a dinner (categorised by hand) paid back by a friend. */
  async function setup(owner: string, txns: T[] = [DINNER, BACK]) {
    const id = await file(owner);
    await parse(id, doc(txns));
    await setCategory(owner, await idOf(owner, DINNER[2]));
    await link(owner, await idOf(owner, DINNER[2]), await idOf(owner, BACK[2]));
    return id;
  }

  test("the same output keeps the category and the link, and leaves nothing behind", async () => {
    const id = await setup("k-same");
    await parse(id, doc([DINNER, BACK]));
    await parse(id, doc([DINNER, BACK]));
    expect(await categorised("k-same")).toEqual(["Zahlung Pizzeria Roma: food.restaurants"]);
    expect(await links("k-same")).toEqual(["Zahlung Pizzeria Roma <- TWINT MUSTER ANNA"]);
    expect((await rows("k-same")).length).toBe(2);
    expect(await carried("k-same")).toBe(0);
  });

  test("a changed booking text (new dedupe key) keeps them when the date and amount name one booking", async () => {
    const id = await setup("k-text");
    await parse(id, doc([["2025-01-10", -8000, "Pizzeria Roma Bern"], ["2025-01-12", 4000, "MUSTER ANNA"]]));
    expect(await categorised("k-text")).toEqual(["Pizzeria Roma Bern: food.restaurants"]);
    expect(await links("k-text")).toEqual(["Pizzeria Roma Bern <- MUSTER ANNA"]);
  });

  test("changed texts on two bookings with the same date and amount are not guessed; they wait and come back", async () => {
    const owner = "k-ambiguous";
    const other: T = ["2025-01-10", -8000, "Zahlung Kino"];
    const id = await setup(owner, [DINNER, other, BACK]);
    await parse(id, doc([["2025-01-10", -8000, "Buchung A"], ["2025-01-10", -8000, "Buchung B"], BACK]));
    expect(await categorised(owner)).toEqual([]);
    expect(await links(owner)).toEqual([]);
    expect(await carried(owner)).toBe(2);
    await parse(id, doc([DINNER, other, BACK]));
    expect(await categorised(owner)).toEqual(["Zahlung Pizzeria Roma: food.restaurants"]);
    expect(await links(owner)).toEqual(["Zahlung Pizzeria Roma <- TWINT MUSTER ANNA"]);
    expect(await carried(owner)).toBe(0);
  });

  test("identical bookings on one day keep the category on the same occurrence", async () => {
    const owner = "k-twins";
    const id = await file(owner);
    await parse(id, doc([COFFEE, COFFEE]));
    await setCategory(owner, await idOf(owner, "Kaffee", 1));
    await parse(id, doc([COFFEE, COFFEE]));
    expect((await rows(owner)).map((r) => [r.key.slice(-1), r.src])).toEqual([["1", null], ["2", "user"]]);
  });

  test("identical text with different details follows the details, not the order", async () => {
    const owner = "k-details";
    const a: T = ["2025-01-05", -500, "Kaffee", ["Ref A"]];
    const b: T = ["2025-01-05", -500, "Kaffee", ["Ref B"]];
    const id = await file(owner);
    await parse(id, doc([a, b]));
    await setCategory(owner, await idOf(owner, "Kaffee", 0));
    await older(id);
    await parse(id, doc([b, a]));
    expect((await rows(owner)).filter((r) => r.src === "user").map((r) => r.details)).toEqual([["Ref A"]]);
  });

  test("when the number of identical bookings changes, nothing is attached until it is clear again", async () => {
    const owner = "k-count";
    const id = await file(owner);
    await parse(id, doc([COFFEE, COFFEE]));
    await setCategory(owner, await idOf(owner, "Kaffee", 1));
    await older(id);
    await parse(id, doc([COFFEE]));
    expect(await categorised(owner)).toEqual([]);
    expect(await carried(owner)).toBe(1);
    await parse(id, doc([COFFEE, COFFEE]));
    expect((await rows(owner)).map((r) => r.src)).toEqual([null, "user"]);
  });

  test("a link whose other side is in another file survives re-parsing either side", async () => {
    const owner = "k-twofiles";
    const a = await file(owner, "jan.pdf");
    const b = await file(owner, "feb.pdf");
    const late: T = ["2025-02-02", 4000, "TWINT MUSTER ANNA"];
    const february = { periodStart: "2025-02-01", periodEnd: "2025-02-28" };
    await parse(a, doc([DINNER]));
    await parse(b, doc([late], february));
    await link(owner, await idOf(owner, DINNER[2]), await idOf(owner, late[2]));
    await parse(a, doc([DINNER]));
    await parse(b, doc([late], february));
    await parse(a, doc([["2025-01-10", -8000, "Pizzeria Roma Bern"]]));
    expect(await links(owner)).toEqual(["Pizzeria Roma Bern <- TWINT MUSTER ANNA"]);
    // Both sides gone in turn: the link returns when the second one does.
    await parse(a, doc([DINNER], { reconciled: false }));
    await parse(b, doc([late], { ...february, reconciled: false }));
    await parse(a, doc([DINNER]));
    expect(await links(owner)).toEqual([]);
    await parse(b, doc([late], february));
    expect(await links(owner)).toEqual(["Zahlung Pizzeria Roma <- TWINT MUSTER ANNA"]);
    expect(await carried(owner)).toBe(0);
  });

  test("a re-parse that fails reconciliation books nothing and the next good one restores everything", async () => {
    const owner = "k-fail";
    const id = await setup(owner);
    const bad = doc([DINNER, BACK], { reconciled: false, checks: [{ name: "totals", ok: false, expected: 0, actual: 1 }] });
    await parse(id, bad);
    await parse(id, bad);
    expect(await rows(owner)).toEqual([] as never);
    expect(await carried(owner)).toBe(2);
    await parse(id, doc([DINNER, BACK]));
    expect(await categorised(owner)).toEqual(["Zahlung Pizzeria Roma: food.restaurants"]);
    expect(await links(owner)).toEqual(["Zahlung Pizzeria Roma <- TWINT MUSTER ANNA"]);
    expect(await carried(owner)).toBe(0);
  });

  test("a category set after the old one was set aside wins over it", async () => {
    const owner = "k-newer";
    const id = await file(owner);
    await parse(id, doc([COFFEE, COFFEE]));
    await setCategory(owner, await idOf(owner, "Kaffee", 0));
    await older(id);
    await parse(id, doc([COFFEE]));
    await setCategory(owner, await idOf(owner, "Kaffee"), "food.groceries");
    await parse(id, doc([COFFEE]));
    expect(await categorised(owner)).toEqual(["Kaffee: food.groceries"]);
  });

  test("removing a link also forgets the one still set aside for that income", async () => {
    const owner = "k-unlink";
    const a = await file(owner, "jan.pdf");
    const b = await file(owner, "feb.pdf");
    const late: T = ["2025-02-02", 4000, "TWINT MUSTER ANNA"];
    const february = { periodStart: "2025-02-01", periodEnd: "2025-02-28" };
    await parse(a, doc([DINNER, COFFEE]));
    await parse(b, doc([late], february));
    await link(owner, await idOf(owner, DINNER[2]), await idOf(owner, late[2]));
    await parse(a, doc([DINNER, COFFEE], { reconciled: false }));
    await parse(b, doc([late], february));
    expect(await carried(owner)).toBe(1);
    // The person pairs the income with something else, thinks better of it, and removes that too.
    const d: T = ["2025-01-20", -6000, "Zahlung Kino"];
    const c = await file(owner, "kino.pdf");
    await parse(c, doc([d]));
    await link(owner, await idOf(owner, d[2]), await idOf(owner, late[2]));
    expect(await carried(owner)).toBe(0);
    await unlink(owner, await idOf(owner, late[2]));
    await parse(a, doc([DINNER, COFFEE]));
    expect(await links(owner)).toEqual([]);
  });

  test("an older category set aside never beats a newer hand-set one", async () => {
    const owner = "k-older";
    const id = await file(owner);
    await parse(id, doc([COFFEE, COFFEE]));
    await setCategory(owner, await idOf(owner, "Kaffee", 1), "food.restaurants");
    await older(id);
    await parse(id, doc([COFFEE]));
    await setCategory(owner, await idOf(owner, "Kaffee"), "food.groceries");
    await older(id);
    await parse(id, doc([COFFEE, COFFEE]));
    expect((await categorised(owner)).join()).not.toContain("food.restaurants");
    await older(id);
    await parse(id, doc([COFFEE]));
    expect(await categorised(owner)).toEqual(["Kaffee: food.groceries"]);
  });

  test("twins whose details changed are not told apart by their order", async () => {
    const owner = "k-swapped";
    const id = await file(owner);
    await parse(id, doc([["2025-01-05", -500, "Kaffee", ["Ref A"]], ["2025-01-05", -500, "Kaffee", ["Ref B"]]]));
    await setCategory(owner, await idOf(owner, "Kaffee", 0));
    await older(id);
    await parse(id, doc([["2025-01-05", -500, "Kaffee", ["B"]], ["2025-01-05", -500, "Kaffee", ["A"]]]));
    expect(await categorised(owner)).toEqual([]);
    expect(await carried(owner)).toBe(1);
  });

  test("the same parser reading the same file: the dedupe key names the booking even among new twins", async () => {
    const owner = "k-stable";
    const first = await file(owner, "one.pdf");
    const second = await file(owner, "two.pdf");
    // An undated reading claims no day as complete, so the second file's extra Kaffee is no contradiction.
    await parse(first, doc([COFFEE], { periodStart: undefined, periodEnd: undefined }));
    await parse(second, doc([COFFEE, COFFEE])); // its first Kaffee is already booked by the other file
    await setCategory(owner, (await rows(owner)).find((r) => r.file_id === second)!.id);
    await sql()`delete from files where id = ${first}`;
    await parse(second, doc([COFFEE, COFFEE]));
    expect((await rows(owner)).map((r) => [r.key.slice(-1), r.src])).toEqual([["1", null], ["2", "user"]]);
    expect(await carried(owner)).toBe(0);
  });

  test("a CSV re-parse takes the re-parse lock before the statement lock, like a PDF one", async () => {
    const owner = "k-locks";
    const { householdId } = await asOwner(sql(), owner);
    const mapping = { name: "Example Bank", account: IBAN, accountAnchor: { line: 0, column: 2 }, delimiter: ";", skipLines: 2, openingBalance: { line: 0, column: 1 }, closingBalance: { line: 1, column: 1 }, columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" }, dateFormat: "DD.MM.YYYY", number: { thousands: "'", decimal: "." }, sign: "signed", order: "oldest-first" };
    await sql()`insert into settings (household_id, key, value) values (${householdId}, 'csv_mappings', ${sql().json([mapping])})`;
    const id = await addFile(sql(), owner, "jan.csv", "csv", "text/csv", [`Opening;1'000.00;${IBAN}`, "Closing;995.00", "Date;Text;Amount;Balance", "05.01.2025;Kaffee;-5.00;995.00"].join("\n"));
    let parsing: Promise<void> | undefined;
    await sql().begin(async (other) => {
      await other`select pg_advisory_xact_lock(hashtextextended(${`reparse|${householdId}`}, 0))`;
      parsing = parseFile(sql(), id);
      for (let i = 0; ; i++) {
        const [w] = await sql()`select count(*)::int as n from pg_locks l join pg_database d on d.oid = l.database where d.datname = current_database() and l.locktype = 'advisory' and not l.granted`;
        if (w!.n) break;
        if (i > 500) throw new Error("the parse never waited");
        await Bun.sleep(10);
      }
      const [free] = await other`select pg_try_advisory_xact_lock(hashtextextended(${`statement|${householdId}|${IBAN}`}, 0)) as ok`;
      expect(free!.ok).toBe(true);
    });
    await parsing;
    expect((await rows(owner)).length).toBe(1);
  });

  test("private bookings stay private, and what is set aside is readable by no member", async () => {
    const owner = "k-private";
    const { userId, householdId } = await asOwner(sql(), owner);
    const id = await file(owner);
    await sql()`update files set private_to = ${userId}, uploaded_by = ${userId} where id = ${id}`;
    await parse(id, doc([DINNER, BACK]));
    await sql()`update transactions set category_id = 'food.restaurants', category_source = 'user' where file_id = ${id} and amount < 0`;
    await parse(id, doc([DINNER, BACK], { reconciled: false }));
    const [c] = await sql()`select data->'booking'->>'privateTo' as p from reparse_carry where household_id = ${householdId}`;
    expect(c!.p).toBe(userId);
    const seen = await withCtx(appOf(sql()), { householdId, userId }, (tx) => db(tx).execute("select count(*)::int as n from reparse_carry"));
    expect((seen as unknown as { n: number }[])[0]!.n).toBe(0);
    await parse(id, doc([DINNER, BACK]));
    expect((await sql()`select private_to, category_source from transactions where file_id = ${id} and amount < 0`)[0]).toEqual({ private_to: userId, category_source: "user" });
  });

  test("what was private to one member is never put on a booking private to another", async () => {
    const owner = "k-other";
    const me = await asOwner(sql(), owner);
    const them = await asOwner(sql(), "k-other-them");
    const id = await file(owner);
    await sql()`update files set private_to = ${me.userId}, uploaded_by = ${me.userId} where id = ${id}`;
    await parse(id, doc([DINNER]));
    await sql()`update transactions set category_id = 'food.restaurants', category_source = 'user' where file_id = ${id}`;
    await parse(id, doc([DINNER], { reconciled: false }));
    await sql()`update reparse_carry set data = jsonb_set(data, '{booking,privateTo}', to_jsonb(${them.userId}::text)) where household_id = ${me.householdId}`;
    await parse(id, doc([DINNER]));
    expect(await categorised(owner)).toEqual([]);
  });

  test("deleting the file drops what was set aside for it", async () => {
    const owner = "k-delete";
    const id = await setup(owner);
    await parse(id, doc([DINNER, BACK], { reconciled: false }));
    await sql()`delete from files where id = ${id}`;
    expect(await carried(owner)).toBe(0);
  });
});

integration("re-parse of a camt.053 file", (database) => {
  test("keeps a hand-set category", async () => {
    const sql = database().sql;
    const bal = (cd: string, amt: string, dt: string) => `<Bal><Tp><CdOrPrtry><Cd>${cd}</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${dt}</Dt></Dt></Bal>`;
    const entry = `<Ntry><Amt Ccy="CHF">42.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2025-01-10</Dt></BookgDt><ValDt><Dt>2025-01-10</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Pizzeria Roma</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr><Stmt><Id>S</Id><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct>${bal("OPBD", "1000.00", "2025-01-01")}${entry}${bal("CLBD", "957.25", "2025-01-31")}</Stmt></BkToCstmrStmt></Document>`;
    const id = await addFile(sql, "k-camt", "jan.xml", "camt053", "application/xml", xml);
    await parseFile(sql, id);
    await sql`update transactions set category_id = 'food.restaurants', category_source = 'user' where file_id = ${id}`;
    await parseFile(sql, id);
    expect(await sql`select category_id, category_source from transactions where file_id = ${id}`).toEqual([{ category_id: "food.restaurants", category_source: "user" }] as never);
  });
});
