import { extractDocument, parse as parseDoc, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { textPdf } from "../../core/src/test-support/pdf";

import { addFile, hid, integration, parseFile } from "./int-support";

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

  test("replaces the bank's holdings of the same date, depot and ISIN, and the bank's reparse adds nothing", async () => {
    const a = await bank("e-replace", "111111");
    await bank("e-replace", "999.999");
    await upload("e-replace");
    const after = [...fromTax, { account: "999.999", value: "100" }];
    expect(await rows("e-replace")).toEqual(after);
    await parseFile(db().sql, a, blank, statement("111111"));
    expect(await rows("e-replace")).toEqual(after);
  });

  test("replaces a row without a depot number", async () => {
    await bank("e-none", undefined);
    await upload("e-none");
    expect(await rows("e-none")).toEqual(fromTax);
  });

  test("a statement that does not add up replaces nothing and stores nothing", async () => {
    await bank("e-bad", "111.111");
    const id = await upload("e-bad", xml.replace('totalTaxValue="13456.80"', 'totalTaxValue="1.00"'));
    expect(await rows("e-bad")).toEqual([{ account: "111.111", value: "100" }]);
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
