// Overlapping documents (RFC 0013): every document that reconciles is accepted, a booking it shares
// with another is stored once with both as sources. Synthetic data only: MUSTER ANNA, Pizzeria Roma.
import type { Extracted, ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, asOwner, hid, integration, ownerMiddleware, parseFile, type Db } from "./int-support";
import { fileRoutes } from "./routes/files";

const IBAN = "CH9300762011623852957";
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] }, ocr: false });

type Line = [date: string, amount: number, text: string];
interface Spec {
  lines: Line[];
  from: string;
  to: string;
  opening: number;
  kind?: string;
  account?: string;
}
const read = (s: Spec) =>
  ({
    kind: "account",
    account: s.account ?? IBAN,
    reconciled: true,
    checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }],
    opening: s.opening,
    closing: s.lines.reduce((a, l) => a + l[1], s.opening),
    periodStart: s.from,
    periodEnd: s.to,
    txns: s.lines.map(([date, amount, text]) => ({ date, amount, text, details: [], boxes: [{ page: 1, x0: 1, y0: 1, x1: 2, y1: 2 }] })),
  }) as unknown as ParsedDoc;

/** The truth every document below is a part of: two identical coffees on the 20th. */
const TRUTH: Line[] = [
  ["2025-01-05", 200000, "Gutschrift Muster AG"],
  ["2025-01-20", -500, "Kaffee Muster"],
  ["2025-01-20", -500, "Kaffee Muster"],
  ["2025-01-25", -4275, "Pizzeria Roma"],
  ["2025-02-03", -215200, "Miete MUSTER ANNA"],
  ["2025-02-14", -990, "Kiosk Muster"],
];
const OPENING = 100000;
/** The part of the truth from `from` to `to`, each line worded as the layout does it. */
const part = (from: string, to: string, word: (t: string) => string = (t) => t, kind = "rep"): Spec => ({
  from,
  to,
  kind,
  opening: TRUTH.filter((l) => l[0] < from).reduce((a, l) => a + l[1], OPENING),
  lines: TRUTH.filter((l) => l[0] >= from && l[0] <= to).map(([d, a, t]) => [d, a, word(t)]),
});
const monthly = part("2025-01-01", "2025-01-31", (t) => `${t} CHF`, "yuh");
const yearly = part("2025-01-01", "2025-12-31", (t) => `Zahlung mit Debitkarte ${t}`, "yuh");
const middle = part("2025-01-15", "2025-02-28", (t) => t.toUpperCase());

const money = (rappen: number) => (Math.abs(rappen) / 100).toFixed(2);
/** A camt.053 without a period element: its dates are those of its balances. */
const camt = (openDay: string, opening: number, closeDay: string, lines: Line[]) => {
  const bal = (cd: string, v: number, d: string) => `<Bal><Tp><CdOrPrtry><Cd>${cd}</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">${money(v)}</Amt><CdtDbtInd>${v < 0 ? "DBIT" : "CRDT"}</CdtDbtInd><Dt><Dt>${d}</Dt></Dt></Bal>`;
  const entries = lines.map(([d, a, t]) => `<Ntry><Amt Ccy="CHF">${money(a)}</Amt><CdtDbtInd>${a < 0 ? "DBIT" : "CRDT"}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${d}</Dt></BookgDt><AddtlNtryInf>${t}</AddtlNtryInf></Ntry>`);
  const closing = lines.reduce((s, l) => s + l[1], opening);
  return `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr><Stmt><Id>S1</Id><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct>${bal("OPBD", opening, openDay)}${entries.join("")}${bal("CLBD", closing, closeDay)}</Stmt></BkToCstmrStmt></Document>`;
};
const uploadCamt = async (db: Db, owner: string, xml: string) => {
  const id = await addFile(db.sql, owner, `doc-${++n}.xml`, "camt053", "application/xml", xml);
  await parseFile(db.sql, id, extract);
  return id;
};

const app = (db: Db) => {
  const a = new Hono<Env>();
  a.use("*", ownerMiddleware(db.sql));
  a.route("/v1", fileRoutes());
  return async (owner: string, method: string, path: string) => {
    const res = await a.request(`/v1${path}`, { method, headers: { "x-owner": owner } });
    return { status: res.status, json: (await res.json()) as any };
  };
};

let n = 0;
const upload = async (db: Db, owner: string, s: Spec, parsed = s) => {
  const id = await addFile(db.sql, owner, `doc-${++n}.pdf`, s.kind ?? "rep", "application/pdf", `${owner}-${n}`);
  await parseFile(db.sql, id, extract, () => read(parsed));
  return id;
};
const amounts = async (db: Db, owner: string) =>
  (await db.sql`select booking_date::text as d, amount::int as a from transactions where household_id = ${hid(db.sql, owner)} order by 1, 2`).map((r) => `${r.d} ${r.a}`);
const want = (lines: Line[]) => lines.map((l) => `${l[0]} ${l[1]}`).sort((a, b) => a.localeCompare(b, "en", { numeric: false }));
const sorted = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, "en", { numeric: false }));
const parseOf = async (db: Db, id: string) => (await db.sql`select status, error, checks, summary from parses where file_id = ${id} and current`)[0]!;
const failed = async (db: Db, id: string) => ((await parseOf(db, id)).checks as { name: string; ok: boolean }[]).filter((c) => !c.ok).map((c) => c.name);
/** How many documents show each booking. */
const shown = async (db: Db, owner: string) =>
  (await db.sql`select (select count(distinct s.file_id)::int from booking_sources s where s.transaction_id = t.id and s.kind in ('statement','camt053','csv')) as n from transactions t where household_id = ${hid(db.sql, owner)} order by t.booking_date, t.amount`).map((r) => r.n as number);

const permutations = <T>(xs: T[]): T[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

integration("overlapping documents", (db) => {
  test("monthly, yearly and a mid-month statement, in every order, book each payment once", async () => {
    for (const [i, order] of permutations([monthly, yearly, middle]).entries()) {
      const owner = `perm-${i}`;
      const docs = [];
      for (const s of order) docs.push(await upload(db(), owner, s));
      for (const id of docs) expect(await parseOf(db(), id)).toMatchObject({ status: "ok" });
      expect(sorted(await amounts(db(), owner))).toEqual(want(TRUTH));
      expect((await shown(db(), owner)).reduce((a, b) => a + b, 0)).toBe(monthly.lines.length + yearly.lines.length + middle.lines.length);
      expect((await db().sql`select count(*)::int as n from statements where household_id = ${hid(db().sql, owner)}`)[0]!.n).toBe(3);
    }
  });

  test("a partial overlap adds only what is new, and a reread of either changes nothing", async () => {
    const owner = "partial";
    const a = await upload(db(), owner, part("2025-01-01", "2025-01-22"));
    const b = await upload(db(), owner, middle);
    expect(sorted(await amounts(db(), owner))).toEqual(want(TRUTH));
    const ids = async () => (await db().sql`select id from transactions where household_id = ${hid(db().sql, owner)} order by id`).map((r) => r.id);
    const before = await ids();
    await parseFile(db().sql, a, extract, () => read(part("2025-01-01", "2025-01-22")));
    await parseFile(db().sql, b, extract, () => read(middle));
    expect(sorted(await amounts(db(), owner))).toEqual(want(TRUTH));
    // The bookings both show are the same rows as before.
    const shared = await db().sql`select t.id from transactions t where household_id = ${hid(db().sql, owner)} and booking_date = '2025-01-20'`;
    expect(shared.every((r) => before.includes(r.id))).toBe(true);
  });

  for (const [name, bad, check] of [
    ["lacks a booking of a day it covers", { ...part("2025-01-01", "2025-01-31"), lines: part("2025-01-01", "2025-01-31").lines.slice(0, -1) }, /missing from (this document|another)/],
    ["has a booking the other lacks", { ...part("2025-01-01", "2025-01-31"), lines: [...part("2025-01-01", "2025-01-31").lines, ["2025-01-26", -100, "Neu"] as Line] }, /missing from (this document|another)/],
    ["disagrees on the balance", { ...part("2025-01-01", "2025-01-31"), opening: OPENING + 1 }, /balances/],
  ] as [string, Spec, RegExp][]) {
    test(`a newer document that ${name} is held, in either order, and books nothing`, async () => {
      for (const [i, order] of permutations([part("2025-01-01", "2025-01-31"), bad]).entries()) {
        const owner = `held-${name}-${i}`;
        const first = await upload(db(), owner, order[0]!);
        const rows = await amounts(db(), owner);
        const second = await upload(db(), owner, order[1]!);
        expect(await parseOf(db(), first)).toMatchObject({ status: "ok" });
        const p = await parseOf(db(), second);
        expect(p.status).toBe("review");
        expect(p.error).toContain("contradicts");
        expect((await failed(db(), second)).join("; ")).toMatch(check);
        expect(await amounts(db(), owner)).toEqual(rows);
        expect((await db().sql`select state from files where id = ${second}`)[0]!.state).toBe("review");
      }
    });
  }

  test("deleting one document keeps what another shows, with its category, payback and receipt", async () => {
    for (const which of [0, 1]) {
      const owner = `delete-${which}`;
      const h = hid(db().sql, owner);
      const docs = [await upload(db(), owner, monthly), await upload(db(), owner, middle)];
      const [pizza] = await db().sql`select id from transactions where household_id = ${h} and amount = -4275`;
      const [coffee] = await db().sql`select id from transactions where household_id = ${h} and amount = -500 limit 1`;
      await db().sql`update transactions set category_id = 'food.groceries', category_source = 'user', category_confidence = 1 where id = ${pizza!.id}`;
      await db().sql`insert into reimbursements (household_id, expense_id, income_id) values (${h}, ${pizza!.id}, ${coffee!.id})`;
      const rc = await addFile(db().sql, owner, "quittung.pdf", "receipt", "application/pdf", `${owner}-receipt`);
      await db().sql`insert into receipts (household_id, file_id, provider, model, prompt_version, status, total, merchant, transaction_id, account_id, items) select ${h}, ${rc}, 'manual', 'none', 'none', 'applied', 4275, 'Pizzeria Roma', id, account_id, '[]'::jsonb from transactions where id = ${pizza!.id}`;

      expect((await app(db())(owner, "DELETE", `/files/${docs[which]}`)).status).toBe(200);
      const [kept] = await db().sql`select id, file_id, category_id from transactions where id = ${pizza!.id}`;
      expect(kept).toMatchObject({ file_id: docs[1 - which], category_id: "food.groceries" });
      expect((await db().sql`select count(*)::int as n from reimbursements where expense_id = ${pizza!.id}`)[0]!.n).toBe(1);
      expect((await db().sql`select transaction_id from receipts where file_id = ${rc}`)[0]!.transaction_id).toBe(pizza!.id);
      const left = which === 0 ? middle : monthly;
      expect(sorted(await amounts(db(), owner))).toEqual(want(left.lines));
      expect((await shown(db(), owner)).every((x) => x === 1)).toBe(true);
      // The document page of the survivor lists all its bookings.
      const page = await app(db())(owner, "GET", `/files/${docs[1 - which]}`);
      expect(page.json.transactions.length).toBe(left.lines.length);
      expect((await app(db())(owner, "DELETE", `/files/${docs[1 - which]}`)).status).toBe(200);
      expect(await amounts(db(), owner)).toEqual([]);
    }
  });

  test("a document that owns none of its bookings still lists them", async () => {
    const owner = "listed";
    await upload(db(), owner, yearly);
    const b = await upload(db(), owner, monthly);
    const page = await app(db())(owner, "GET", `/files/${b}`);
    expect(page.json.transactions.map((t: { text: string }) => t.text)).toHaveLength(monthly.lines.length);
    expect(page.json.transactions.every((t: { boxes: unknown[] }) => t.boxes.length === 1)).toBe(true);
  });

  test("a held document is read again when the one it contradicts is deleted", async () => {
    const owner = "unblocked";
    const a = await upload(db(), owner, { ...part("2025-01-01", "2025-01-31"), opening: OPENING + 1 });
    const b = await upload(db(), owner, part("2025-01-01", "2025-01-31"));
    expect((await parseOf(db(), b)).status).toBe("review");
    await app(db())(owner, "DELETE", `/files/${a}`);
    expect((await db().sql`select count(*)::int as n from jobs where kind = 'parse' and payload->>'fileId' = ${b}`)[0]!.n).toBe(1);
    await parseFile(db().sql, b, extract, () => read(part("2025-01-01", "2025-01-31")));
    expect((await parseOf(db(), b)).status).toBe("ok");
  });

  test("a document that stops reconciling leaves the bookings another shows", async () => {
    const owner = "regress";
    const a = await upload(db(), owner, monthly);
    await upload(db(), owner, yearly);
    const bad = { ...(read(monthly) as object), reconciled: false } as unknown as ParsedDoc;
    await parseFile(db().sql, a, extract, () => bad);
    expect(sorted(await amounts(db(), owner))).toEqual(want(yearly.lines));
    expect((await shown(db(), owner)).every((x) => x === 1)).toBe(true);
  });

  test("a private account stays private, and a housemate's document of it is not booked", async () => {
    const owner = "priv";
    const { householdId, userId } = await asOwner(db().sql, owner);
    await upload(db(), owner, monthly);
    await db().sql`update accounts set private_to = ${userId} where household_id = ${householdId}`;
    await db().sql`update statements set private_to = ${userId} where household_id = ${householdId}`;
    await db().sql`update transactions set private_to = ${userId} where household_id = ${householdId}`;
    const id = await addFile(db().sql, owner, "y.pdf", "yuh", "application/pdf", "priv-yearly");
    await db().sql`update files set uploaded_by = ${userId} where id = ${id}`;
    await parseFile(db().sql, id, extract, () => read(yearly));
    const open = await db().sql`select 1 from transactions where household_id = ${householdId} and private_to is null
      union all select 1 from booking_sources where household_id = ${householdId} and private_to is null`;
    expect(open.length).toBe(0);
    expect(sorted(await amounts(db(), owner))).toEqual(want(yearly.lines));
    const [other] = await db().sql`insert into users (username) values ('priv-mate') returning id`;
    const theirs = await addFile(db().sql, owner, "m.pdf", "rep", "application/pdf", "priv-mate-doc");
    await db().sql`update files set uploaded_by = ${other!.id} where id = ${theirs}`;
    await parseFile(db().sql, theirs, extract, () => read(middle));
    expect((await parseOf(db(), theirs)).status).toBe("review");
    // Nothing is said of what the account holds.
    expect(await failed(db(), theirs)).toEqual(["this account number is already registered in your household"]);
    expect(sorted(await amounts(db(), owner))).toEqual(want(yearly.lines));
  });
  // Both include the 20th, on which money came and went: the balances then meet, and still the day is shared.
  test("inclusive periods sharing a day that nets to zero book it once", async () => {
    const day: Line[] = [["2025-01-20", -500, "Kaffee Muster"], ["2025-01-20", 500, "Storno Muster"]];
    const a: Spec = { from: "2025-01-01", to: "2025-01-20", opening: OPENING, lines: [["2025-01-05", -100, "Kiosk Muster"], ...day] };
    const b: Spec = { from: "2025-01-20", to: "2025-01-31", opening: OPENING - 100, lines: [...day, ["2025-01-25", -4275, "Pizzeria Roma"]] };
    for (const [i, order] of permutations([a, b]).entries()) {
      const owner = `netzero-${i}`;
      for (const s of order) expect(await parseOf(db(), await upload(db(), owner, s))).toMatchObject({ status: "ok" });
      expect(sorted(await amounts(db(), owner))).toEqual(want([...a.lines, b.lines[2]!]));
    }
  });

  // camt.053 without a period element: the second starts on the day the first closed, each with a coffee of that day.
  test("two chained camt.053 statements and an overview, in every order, book each payment once", async () => {
    const firstHalf = camt("2025-01-01", OPENING, "2025-01-20", TRUTH.slice(0, 2));
    const secondHalf = camt("2025-01-20", OPENING + 199500, "2025-02-14", TRUTH.slice(2));
    const overview = part("2025-01-01", "2025-02-28");
    for (const [i, order] of permutations<string | Spec>([firstHalf, secondHalf, overview]).entries()) {
      const owner = `chain-${i}`;
      for (const d of order) {
        const id = typeof d === "string" ? await uploadCamt(db(), owner, d) : await upload(db(), owner, d);
        expect(await parseOf(db(), id)).toMatchObject({ status: "ok" });
      }
      expect(sorted(await amounts(db(), owner))).toEqual(want(TRUTH));
    }
  });

  test("a reread that contradicts another document keeps what the file had booked", async () => {
    const owner = "reread";
    const a = await upload(db(), owner, part("2025-01-01", "2025-01-31"));
    await upload(db(), owner, middle);
    const before = await amounts(db(), owner);
    await parseFile(db().sql, a, extract, () => read({ ...part("2025-01-01", "2025-01-31"), opening: OPENING + 1 }));
    expect((await parseOf(db(), a)).status).toBe("review");
    expect(await amounts(db(), owner)).toEqual(before);
    expect((await db().sql`select count(*)::int as n from statements where file_id = ${a}`)[0]!.n).toBe(1);
  });

  test("a camt.053 reread that is held keeps what the file had booked", async () => {
    const owner = "reread-camt";
    const a = await uploadCamt(db(), owner, camt("2025-01-01", OPENING, "2025-01-31", TRUTH.slice(0, 4)));
    const b = await upload(db(), owner, middle);
    const before = await amounts(db(), owner);
    // The other document now says something else about the balance.
    await db().sql`update statements set opening = opening + 1, closing = closing + 1 where file_id = ${b}`;
    await parseFile(db().sql, a, extract);
    expect((await parseOf(db(), a)).status).toBe("review");
    expect(await amounts(db(), owner)).toEqual(before);
  });

});
