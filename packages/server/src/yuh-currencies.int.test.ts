import { type Extracted } from "@finance/core";
import { expect, test } from "bun:test";

import { monthly, overview, type Booking } from "../../core/src/test-support/yuh-layout";
import { addFile, hid, integration, parseFile } from "./int-support";

// RFC 0012 step 6: Yuh's currency sections, read by the real parser. Synthetic data only.

const card = (amount: string, date = "02.03.2026"): Booking => ({ date, desc: ["Zahlung mit Debitkarte - Pizzeria Roma"], amount });
const exchange = (amount: string, date = "02.03.2026"): Booking => ({ date, desc: ["Transfer"], amount });

const CHF = { currency: "CHF", opening: "500.00", bookings: [card("-45.50")] };
const EUR = { currency: "EUR", opening: "100.00", bookings: [card("-25.00", "05.03.2026")] };
const UNUSED = { currency: "USD", opening: "0.00", bookings: [] };

integration("Yuh statements in several currencies", (database) => {
  const sql = () => database().sql;
  const upload = async (owner: string, name: string, pdf: Extracted["pdf"]) => {
    const id = await addFile(sql(), owner, name, "yuh", "application/pdf", owner + name);
    await parseFile(sql(), id, async () => ({ pdf, ocr: false }));
    return id;
  };
  const booked = async (owner: string) =>
    (await sql()`select a.currency, count(t.id)::int as n from accounts a left join transactions t on t.account_id = a.id where a.household_id = ${hid(sql(), owner)} group by a.currency order by a.currency`).map((r) => [r.currency, r.n]);
  const statements = async (owner: string) =>
    (await sql()`select a.currency, s.file_id, s.opening::int as opening, s.closing::int as closing from statements s join accounts a on a.id = s.account_id where s.household_id = ${hid(sql(), owner)} order by a.currency, s.opening`).map((r) => [r.currency, r.opening, r.closing]);
  const parse = async (id: string) => (await sql()`select status, checks, summary from parses where file_id = ${id} and current`)[0]! as unknown as { status: string; checks: { name: string; ok: boolean }[]; summary: Record<string, unknown> };
  const failed = async (id: string) => (await parse(id)).checks.filter((c) => !c.ok).map((c) => c.name);

  test("an overview books each currency into its own account; an unused one opens none", async () => {
    const id = await upload("y-all", "2026.pdf", overview([CHF, EUR, UNUSED]));
    expect(await booked("y-all")).toEqual([["CHF", 1], ["EUR", 1]]);
    expect((await parse(id)).status).toBe("ok");
    expect((await parse(id)).summary).toMatchObject({ count: 2, opening: 50000, empty: [{ currency: "USD", periodStart: "2026-03-01", periodEnd: "2026-03-31" }] });
    // Read again: the same rows.
    await parseFile(sql(), id, async () => ({ pdf: overview([CHF, EUR, UNUSED]), ocr: false }));
    expect(await booked("y-all")).toEqual([["CHF", 1], ["EUR", 1]]);
  });

  test("a monthly statement and an overview cover each other currency by currency", async () => {
    await upload("y-month", "eur.pdf", monthly({ currency: "EUR", opening: "100.00", pages: [[card("-25.00", "05.03.2026")]] }));
    const year = await upload("y-month", "2026.pdf", overview([CHF, EUR]));
    // The euros are booked already; the francs are not.
    expect(await booked("y-month")).toEqual([["CHF", 1], ["EUR", 1]]);
    expect((await parse(year)).status).toBe("review");
    expect(await failed(year)).toEqual(["EUR: period not already booked from another statement"]);
    const chf = await upload("y-month", "chf.pdf", monthly({ opening: "500.00", pages: [[card("-45.50")]] }));
    expect((await parse(chf)).status).toBe("review");
    expect(await booked("y-month")).toEqual([["CHF", 1], ["EUR", 1]]);
  });

  test("an unused currency of a known account is recorded as covered, and blocks nothing", async () => {
    await upload("y-known", "usd.pdf", monthly({ currency: "USD", opening: "3.00", pages: [[]] }));
    await upload("y-known", "2026.pdf", overview([CHF, UNUSED]));
    expect(await statements("y-known")).toEqual([["CHF", 50000, 45450], ["USD", 0, 0], ["USD", 300, 300]]);
  });

  test("an account opened after the document was read takes its coverage over", async () => {
    await upload("y-late", "2026.pdf", overview([CHF, UNUSED]));
    expect(await booked("y-late")).toEqual([["CHF", 1]]);
    // In and out again: zero balances, but it has bookings, so it opens the account.
    const usd = await upload("y-late", "usd.pdf", monthly({ currency: "USD", opening: "0.00", pages: [[exchange("10.00"), card("-10.00")]] }));
    expect((await parse(usd)).status).toBe("ok");
    expect(await booked("y-late")).toEqual([["CHF", 1], ["USD", 2]]);
    expect(await statements("y-late")).toEqual([["CHF", 50000, 45450], ["USD", 0, 0], ["USD", 0, 0]]);
  });

  test("a monthly statement of an unused currency opens no account", async () => {
    const id = await upload("y-none", "usd.pdf", monthly({ currency: "USD", opening: "0.00", pages: [[]] }));
    expect((await parse(id)).status).toBe("ok");
    expect(await booked("y-none")).toEqual([]);
  });
});
