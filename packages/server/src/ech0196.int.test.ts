import { extractDocument, parse as parseDoc, withCtx, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { textPdf } from "../../core/src/test-support/pdf";

import { effectiveHoldings } from "./holdings";
import { addFile, asOwner, hid, integration, parseFile } from "./int-support";

// The e-tax statement against holdings another document stored. Synthetic data only.
const xml: string = JSON.parse(readFileSync(new URL("../../core/src/parsers/ch/ech0196/fixtures/zurich.words.json", import.meta.url), "utf8")).ech.xml;
const blank = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Depotauszug", x0: 1, y0: 1, x1: 2, y1: 2 }] }, ocr: false });
const tax = (source: string) => async (): Promise<Extracted> => ({ pdf: { pages: [], words: [], ech: { xml: source, from: "attachment" } }, ocr: false });
/** A bank's holdings statement; depot numbers are printed with dots here, the tax statement has none or other ones. */
const statement = (account: string | undefined) => () =>
  ({
    kind: "evidence", doc: "dep_holdings", date: "2025-12-31", account, fields: {}, boxes: [], trades: [], txns: [], reconciled: true,
    checks: [{ name: "positions = Total", ok: true, expected: 1, actual: 1 }],
    holdings: [{ date: "2025-12-31", isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units: 1, price: 1, value: 100 }],
  }) as unknown as ParsedDoc;

integration("eCH-0196 import", (db) => {
  let n = 0;
  const file = (owner: string, kind = "tax") => addFile(db().sql, owner, "TAX_1.pdf", kind, "application/pdf", `ech-${++n}`);
  const rows = async (owner: string) =>
    (await db().sql`select account, value::text as value from holdings where household_id = ${hid(db().sql, owner)} order by account nulls first, value`).map((r) => ({ ...r }));
  const bank = async (owner: string, account: string | undefined) => {
    const id = await file(owner, "dep");
    await parseFile(db().sql, id, blank, statement(account));
    return id;
  };
  const upload = async (owner: string, source = xml) => {
    const id = await file(owner);
    await parseFile(db().sql, id, tax(source), parseDoc);
    return id;
  };
  const fromTax = [{ account: "111.111", value: "100001" }, { account: "222.222", value: "200000" }];

  test("claimed by content, stored per depot, never booked, and stable on reparse", async () => {
    const id = await upload("e-one");
    await parseFile(db().sql, id, tax(xml), parseDoc);
    expect(await rows("e-one")).toEqual(fromTax);
    const [f] = await db().sql`select f.kind, p.parser, p.status from files f join parses p on p.file_id = f.id and p.current where f.id = ${id}`;
    expect({ ...f }).toEqual({ kind: "ech0196", parser: "ch.ech0196", status: "ok" });
    const [t] = await db().sql`select count(*)::int as n from transactions where file_id = ${id}`;
    expect(t!.n).toBe(0);
  });

  /** What counts, as a member reads it: under row-level security. */
  const counted = async (owner: string, user?: string) => {
    const who = await asOwner(db().sql, owner);
    const ctx = { householdId: who.householdId, userId: user ?? who.userId };
    const found = await withCtx(db().app, ctx, (tx) => effectiveHoldings(tx, ctx));
    return found
      .map((r) => ({ account: r.account, value: String(r.value), possibleDuplicate: r.possibleDuplicate }))
      .sort((p, q) => `${p.account ?? ""}|${p.value}`.localeCompare(`${q.account ?? ""}|${q.value}`));
  };
  const seen = (account: string | null, value: string, possibleDuplicate = false) => ({ account, value, possibleDuplicate });
  const tax2 = [seen("111.111", "100001"), seen("222.222", "200000")];
  /** A bank's statement with one position of its own choosing. */
  const position = (account: string | undefined, units: number, value = 100) => () =>
    ({ ...statement(account)(), holdings: [{ date: "2025-12-31", isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units, price: 1, value }] }) as unknown as ParsedDoc;
  const own = async (owner: string, doc: ReturnType<typeof position>) => {
    const id = await file(owner, "dep");
    await parseFile(db().sql, id, blank, doc);
    return id;
  };

  test("supersedes the bank's holdings of the same depot without deleting them, in either order", async () => {
    await bank("e-first", "111111");
    await bank("e-first", "999.999");
    const id = await upload("e-first");
    expect(await counted("e-first")).toEqual([...tax2, seen("999.999", "100")]);
    expect((await rows("e-first")).length).toBe(4);
    await upload("e-after");
    await bank("e-after", "111111");
    expect(await counted("e-after")).toEqual(tax2);
    // Deleting the tax statement brings the bank's figures back.
    await db().sql`delete from files where id = ${id}`;
    expect(await counted("e-first")).toEqual([seen("111111", "100"), seen("999.999", "100")]);
  });

  test("a numberless row is never dropped or hidden, only flagged when it looks the same", async () => {
    await own("e-same", position(undefined, 10, 100001));
    await upload("e-same");
    expect((await rows("e-same")).length).toBe(3);
    expect(await counted("e-same")).toEqual([seen(null, "100001", true), ...tax2]);
    await bank("e-none", undefined);
    await upload("e-none");
    expect(await counted("e-none")).toEqual([seen(null, "100"), ...tax2]);
  });

  test("one depot written with and without its suffix counts once", async () => {
    const long = xml.replace('depotNumber="111.111"', 'depotNumber="123-456 789"');
    await own("e-suffix", position("123-456", 10));
    await upload("e-suffix", long);
    expect(await counted("e-suffix")).toEqual([seen("123-456 789", "100001"), seen("222.222", "200000")]);
    // Other units under a shorter number are another position.
    await own("e-other", position("123-456", 3));
    await upload("e-other", long);
    expect((await counted("e-other")).length).toBe(3);
  });

  test("a private tax statement supersedes only for who can see it", async () => {
    const anna = await asOwner(db().sql, "e-priv");
    const [bea] = await db().sql`insert into users (username) values ('e-priv-bea') returning id`;
    await db().sql`insert into memberships (household_id, user_id, role) values (${anna.householdId}, ${bea!.id}, 'member')`;
    await bank("e-priv", "111.111");
    const id = await file("e-priv");
    await db().sql`update files set private_to = ${anna.userId}, uploaded_by = ${anna.userId} where id = ${id}`;
    await parseFile(db().sql, id, tax(xml), parseDoc);
    expect(await counted("e-priv")).toEqual(tax2);
    expect(await counted("e-priv", bea!.id as string)).toEqual([seen("111.111", "100")]);
  });

  test("a statement that does not add up stores nothing", async () => {
    await bank("e-bad", "111.111");
    const id = await upload("e-bad", xml.replace('totalTaxValue="13456.80"', 'totalTaxValue="1.00"'));
    expect(await counted("e-bad")).toEqual([seen("111.111", "100")]);
    const [p] = await db().sql`select status from parses where file_id = ${id} and current`;
    expect(p!.status).toBe("review");
  });

  test("an attached XML is found in a real PDF", async () => {
    const id = await file("e-pdf");
    const real = async (): Promise<Extracted> => {
      const ex = await extractDocument(textPdf([{ x: 50, y: 100, text: "Steuerauszug 13'456.80 350.00 40.13" }]), "application/pdf");
      return { ...ex, pdf: { ...ex.pdf, ech: { xml, from: "attachment" } } };
    };
    await parseFile(db().sql, id, real, parseDoc);
    expect(await rows("e-pdf")).toEqual(fromTax);
  });
});
