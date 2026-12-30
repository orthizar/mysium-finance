import { db, migrate, type Extracted, type ParsedDoc, type ParsedStatement } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { addFile, asOwner, freshDb, hid, integration, migrateBefore, ownerMiddleware, parseFile, routes } from "./int-support";
import { accountRoutes } from "./routes/accounts";
import { agreement } from "./statements";

// RFC 0012 step 1: accounts per number and currency. No parser reads a foreign currency yet, so the
// parse results here are made by hand. Synthetic data only: MUSTER ANNA, example IBAN.
const IBAN = "CH9300762011623852957";
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] }, ocr: false });

type T = [date: string, amount: number, text: string];
const doc = (txns: T[], currency?: string, over: Record<string, unknown> = {}) =>
  ({
    kind: "account",
    account: IBAN,
    ...(currency ? { currency } : {}),
    reconciled: true,
    checks: [{ name: "totals", ok: true, expected: 0, actual: 0 }],
    opening: 100000,
    closing: 100000 + txns.reduce((n, t) => n + t[1], 0),
    periodStart: "2025-01-01",
    periodEnd: "2025-01-31",
    txns: txns.map(([date, amount, text]) => ({ date, amount, text, currency: currency ?? "CHF", details: [], boxes: [] })),
    ...over,
  }) as unknown as ParsedDoc;

const COFFEE: T = ["2025-01-05", -500, "Kaffee"];

integration("foreign-currency accounts (RFC 0012 step 1)", (database) => {
  const sql = () => database().sql;
  const file = (owner: string, name = "konto.pdf") => addFile(sql(), owner, name, "rep", "application/pdf", owner + name);
  const parse = (id: string, d: ParsedDoc) => parseFile(sql(), id, extract, () => d);
  const accountsOf = async (owner: string) => (await sql()`select id, currency, private_to from accounts where household_id = ${hid(sql(), owner)} order by currency`).map((r) => ({ ...r })) as { id: string; currency: string; private_to: string | null }[];
  const rows = async (owner: string) =>
    (await sql()`select t.currency, a.currency as account_currency, t.dedupe_key as key, t.category_source as src, t.private_to from transactions t join accounts a on a.id = t.account_id where t.household_id = ${hid(sql(), owner)} order by t.currency, t.dedupe_key`).map((r) => ({ ...r }));
  const setPrivacy = async (owner: string, id: string, value: boolean) => {
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql()));
    app.route("/v1", accountRoutes());
    return app.request(`/v1/accounts/${id}/privacy`, { method: "PATCH", headers: { "x-owner": owner, "content-type": "application/json" }, body: JSON.stringify({ private: value }) });
  };

  test("one IBAN in two currencies is two accounts; only the foreign one's dedupe keys name its currency", async () => {
    const owner = "c-two";
    const chf = await file(owner, "chf.pdf");
    const eur = await file(owner, "eur.pdf");
    await parse(chf, doc([COFFEE]));
    await parse(eur, doc([COFFEE], "EUR"));
    await parse(eur, doc([COFFEE], "EUR"));
    expect((await accountsOf(owner)).map((a) => a.currency)).toEqual(["CHF", "EUR"]);
    expect(await rows(owner)).toEqual([
      { currency: "CHF", account_currency: "CHF", key: `${IBAN}|2025-01-05|-500|kaffee|1`, src: null, private_to: null },
      { currency: "EUR", account_currency: "EUR", key: `${IBAN}/EUR|2025-01-05|-500|kaffee|1`, src: null, private_to: null },
    ]);
  });

  test("a statement whose bookings are in another currency, or in an unsupported one, stores nothing", async () => {
    const owner = "c-mixed";
    const id = await file(owner);
    const mixed = doc([COFFEE], "EUR") as { txns: { currency: string }[] };
    mixed.txns[0]!.currency = "CHF";
    await expect(parse(id, mixed as unknown as ParsedDoc)).rejects.toThrow("one supported currency");
    await expect(parse(id, doc([COFFEE], "JPY"))).rejects.toThrow("one supported currency");
    expect(await accountsOf(owner)).toEqual([]);
  });

  test("documents are compared within the account's currency only", async () => {
    const owner = "c-cover";
    const { householdId } = await asOwner(sql(), owner);
    const id = await file(owner);
    await parse(id, doc([COFFEE]));
    // A month without any booking contradicts what the account of that currency shows.
    const none = (currency: string) => ({ kind: "account", account: IBAN, currency, reconciled: true, checks: [], opening: 0, closing: 0, periodStart: "2025-01-01", periodEnd: "2025-01-31", txns: [] }) as unknown as ParsedStatement;
    const ask = async (currency: string) => (await db(sql()).transaction((tx) => agreement(tx, householdId, none(currency), "rep", crypto.randomUUID()))).checks.every((c) => c.ok);
    expect(await ask("CHF")).toBe(false);
    expect(await ask("EUR")).toBe(true);
  });

  test("privacy belongs to the number: a new currency inherits it, and the toggle moves every currency", async () => {
    const owner = "c-private";
    const { userId } = await asOwner(sql(), owner);
    const chf = await file(owner, "chf.pdf");
    await parse(chf, doc([COFFEE]));
    expect((await setPrivacy(owner, (await accountsOf(owner))[0]!.id, true)).status).toBe(200);
    const eur = await file(owner, "eur.pdf");
    await sql()`update files set uploaded_by = ${userId} where id = ${eur}`;
    await parse(eur, doc([COFFEE], "EUR"));
    expect((await accountsOf(owner)).map((a) => a.private_to)).toEqual([userId, userId]);
    expect((await rows(owner)).map((r) => r.private_to)).toEqual([userId, userId]);
    // Another member's file may not feed the number in any currency.
    const other = await file(owner, "usd.pdf");
    await parse(other, doc([COFFEE], "USD"));
    expect((await accountsOf(owner)).map((a) => a.currency)).toEqual(["CHF", "EUR"]);

    // Toggled through the EUR account: both move, with their bookings and files.
    const eurId = (await accountsOf(owner))[1]!.id;
    expect((await setPrivacy(owner, eurId, false)).status).toBe(200);
    expect((await accountsOf(owner)).map((a) => a.private_to)).toEqual([null, null]);
    expect((await rows(owner)).map((r) => r.private_to)).toEqual([null, null]);
    expect((await sql()`select private_to from files where id in (${chf}, ${eur})`).map((r) => r.private_to)).toEqual([null, null]);
    expect((await setPrivacy(owner, eurId, true)).status).toBe(200);
    expect((await accountsOf(owner)).map((a) => a.private_to)).toEqual([userId, userId]);
  });

  test("a hand-set category stays in its currency through a re-parse", async () => {
    const owner = "c-keep";
    const chf = await file(owner, "chf.pdf");
    const eur = await file(owner, "eur.pdf");
    await parse(chf, doc([COFFEE]));
    await parse(eur, doc([COFFEE], "EUR"));
    const [t] = await sql()`select id from transactions where household_id = ${hid(sql(), owner)} and currency = 'EUR'`;
    expect((await (await routes(sql()))(owner, "POST", `/transactions/${t!.id}/category`, { category: "food.restaurants" })).status).toBe(200);
    await parse(eur, doc([["2025-01-05", -500, "Kaffee Bern"]], "EUR"));
    await parse(chf, doc([COFFEE]));
    expect((await rows(owner)).map((r) => [r.currency, r.src])).toEqual([["CHF", null], ["EUR", "user"]]);
  });

  test("a reading from a scan that is not in francs says so", async () => {
    const owner = "c-scan";
    const id = await file(owner);
    const scan = async (): Promise<Extracted> => ({ ...(await extract()), ocr: true });
    await parseFile(sql(), id, scan, () => doc([COFFEE], "EUR"));
    const [p] = await sql()`select summary from parses where file_id = ${id} and current`;
    expect(p!.summary).toMatchObject({ ocr: true, currency: "EUR", opening: 100000 });
  });

  test("an existing installation upgrades: accounts become CHF, keys stay, and a re-parse adds nothing", async () => {
    const fresh = await freshDb({ migrate: false });
    try {
      const { sql, owner } = fresh;
      await migrateBefore(owner, "029");
      const [h] = await sql`insert into households (name) values ('muster') returning id`;
      const [a] = await sql`insert into accounts (household_id, kind, number) values (${h!.id}, 'account', ${IBAN}) returning id`;
      const [f] = await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${h!.id}, 'old', 'x.pdf', 'application/pdf', 1, 'rep') returning id`;
      const key = `${IBAN}|2025-01-05|-500|kaffee|1`;
      await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h!.id}, ${a!.id}, ${f!.id}, '2025-01-05', -500, 'Kaffee', ${key})`;

      await migrate(owner);
      await migrate(owner);

      expect([...(await sql`select currency from accounts`)].map((r) => ({ ...r }))).toEqual([{ currency: "CHF" }]);
      expect((await sql`select currency, amount::int as amount, dedupe_key from transactions`)[0]).toMatchObject({ currency: "CHF", amount: -500, dedupe_key: key });
      await sql`insert into categories (id, name, kind) values ('other.uncategorised', 'Uncategorised', 'expense') on conflict do nothing`;
      await parseFile(sql, f!.id as string, extract, () => doc([COFFEE]));
      expect((await sql`select dedupe_key from transactions`).map((r) => r.dedupe_key)).toEqual([key]);
      expect((await sql`select count(*)::int as n from accounts`)[0]!.n).toBe(1);
    } finally {
      await fresh.drop();
    }
  });
});
