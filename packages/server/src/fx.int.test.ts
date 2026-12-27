import { withCtx, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { appOf, asOwner, integration, ownerMiddleware } from "./int-support";
import { fxRoutes } from "./routes/fx";
import { householdRoutes } from "./routes/household";

// RFC 0012 step 2: which rate applies (the view transactions_chf), rounding, and who sees what.
// Every test has its own household; fx_history is instance-wide, so its tests use their own dates.

const make = (sql: Sql) => {
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(sql));
  app.route("/v1", fxRoutes());
  app.route("/v1", householdRoutes());
  return async (who: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
};

let n = 0;

integration("exchange rates (migration 029, routes/fx.ts)", (database) => {
  const sql = () => database().sql;

  /** A household of its own with one EUR account; `book` adds a booking and returns its franc value as `who` sees it. */
  async function household(label = "fx") {
    const owner = `${label}-${n++}`;
    const { householdId, userId } = await asOwner(sql(), owner);
    const [a] = await sql()`insert into accounts (household_id, kind, number, currency) values (${householdId}, 'account', ${"CH" + owner}, 'EUR') returning id`;
    const [f] = await sql()`insert into files (household_id, sha256, name, mime, size, kind) values (${householdId}, ${owner}, 'x.pdf', 'application/pdf', 1, 'rep') returning id`;
    let k = 0;
    const booking = async (date: string, amount: number, { currency = "EUR", privateTo = null as string | null } = {}) =>
      (await sql()`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, currency, text, dedupe_key) values (${householdId}, ${privateTo}, ${a!.id}, ${f!.id}, ${date}, ${amount}, ${currency}, 'Kaffee', ${owner + k++}) returning id`)[0]!.id as string;
    const seen = (id: string, viewer = userId) =>
      withCtx(appOf(sql()), { householdId, userId: viewer }, async (tx) => {
        const [r] = await tx`select amount_chf::text as chf from transactions_chf where id = ${id}`;
        return r ? (r.chf as string | null) : "hidden";
      });
    const manual = (date: string, rate: string, privateTo: string | null = null, currency = "EUR") =>
      sql()`insert into fx_rates (household_id, private_to, currency, as_of, rate) values (${householdId}, ${privateTo}, ${currency}, ${date}, ${rate})`;
    const value = async (date: string, amount = 10000, opts: { currency?: string; privateTo?: string | null } = {}) => seen(await booking(date, amount, opts));
    return { owner, householdId, userId, booking, seen, manual, value };
  }
  const synced = (date: string, rate: string, publishedOn = date, currency = "EUR") =>
    sql()`insert into fx_history (currency, date, rate, published_on, provider) values (${currency}, ${date}, ${rate}, ${publishedOn}, 'ECB')`;

  test("francs are themselves; without a rate the franc value is null, never 1:1", async () => {
    const h = await household();
    expect(await h.value("2001-03-05", -500, { currency: "CHF" })).toBe("-500");
    expect(await h.value("2001-03-05", -500)).toBeNull();
    await h.manual("2001-03-05", "0.9", null, "USD"); // another currency's rate
    expect(await h.value("2001-03-05", -500)).toBeNull();
  });

  test("the newest rate within the 10 days up to the booking applies; a later one never does", async () => {
    const h = await household();
    await h.manual("2002-03-10", "0.9");
    expect(await h.value("2002-03-09")).toBeNull(); // not backwards
    expect(await h.value("2002-03-10")).toBe("9000");
    expect(await h.value("2002-03-19")).toBe("9000"); // the tenth day
    expect(await h.value("2002-03-20")).toBeNull();
    await h.manual("2002-03-15", "0.8");
    expect(await h.value("2002-03-19")).toBe("8000");
    expect(await h.value("2002-03-14")).toBe("9000");
  });

  test("a synced rate counts from the day it was published; a manual rate of that day overrides it until the next publication", async () => {
    const h = await household();
    // Friday's rate, carried over the weekend; Monday's.
    for (const d of ["2003-03-07", "2003-03-08", "2003-03-09"]) await synced(d, "0.95", "2003-03-07");
    await synced("2003-03-10", "0.97");
    expect(await h.value("2003-03-09")).toBe("9500");
    expect(await h.value("2003-03-10")).toBe("9700");
    await h.manual("2003-03-07", "0.5");
    expect(await h.value("2003-03-07")).toBe("5000");
    expect(await h.value("2003-03-09")).toBe("5000"); // the weekend carries Friday
    expect(await h.value("2003-03-10")).toBe("9700"); // published again
    await h.manual("2003-03-09", "0.6"); // newer than Friday's publication
    expect(await h.value("2003-03-09")).toBe("6000");
  });

  test("rows of one publication that disagree (a changed provider) are decided by the earliest day, however stored", async () => {
    const h = await household();
    await synced("2008-03-09", "0.8", "2008-03-07"); // the Sunday, stored first and from another source
    await synced("2008-03-08", "0.85", "2008-03-07");
    await synced("2008-03-07", "0.9");
    expect(await h.value("2008-03-09")).toBe("9000");
    expect(await h.value("2008-03-12")).toBe("9000");
    // The same whatever plan reads the table: without the index the rows arrive as stored.
    const [r] = await sql().begin(async (tx) => {
      await tx`set local enable_indexscan = off`;
      await tx`set local enable_indexonlyscan = off`;
      await tx`set local enable_bitmapscan = off`;
      return tx`select amount_chf::text as chf from transactions_chf where household_id = ${h.householdId} and booking_date = ${"2008-03-12"}`;
    });
    expect(r!.chf).toBe("9000");
  });

  test("a carried rate older than 10 days does not count, however recent its row", async () => {
    const h = await household();
    for (const d of ["2004-03-10", "2004-03-11"]) await synced(d, "0.95", "2004-03-01");
    expect(await h.value("2004-03-10")).toBe("9500");
    expect(await h.value("2004-03-11")).toBeNull();
    expect(await h.value("2004-03-25")).toBeNull();
  });

  test("each booking is rounded to the Rappen, half away from zero, without floats", async () => {
    const h = await household();
    await h.manual("2005-03-01", "0.5");
    expect(await h.value("2005-03-01", 5)).toBe("3");
    expect(await h.value("2005-03-01", -5)).toBe("-3");
    await h.manual("2005-03-02", "0.4999999999");
    expect(await h.value("2005-03-02", 1)).toBe("0");
    await h.manual("2005-03-03", "1.0000000001");
    expect(await h.value("2005-03-03", 9_000_000_000_000_000)).toBe("9000000000900000");
  });

  test("a private rate converts only its owner's private rows, never a shared total; other households' rates never", async () => {
    const h = await household();
    const [bea] = await sql()`insert into users (username) values (${"fx-bea-" + h.owner}) returning id`;
    const beaId = bea!.id as string;
    await sql()`insert into memberships (household_id, user_id, role) values (${h.householdId}, ${beaId}, 'member')`;
    const shared = await h.booking("2006-03-01", 10000);
    const mine = await h.booking("2006-03-01", 10000, { privateTo: h.userId });
    const hers = await h.booking("2006-03-01", 10000, { privateTo: beaId });
    await h.manual("2006-03-01", "0.5", h.userId);
    expect([await h.seen(shared), await h.seen(shared, beaId)]).toEqual([null, null]);
    expect(await h.seen(mine)).toBe("5000");
    expect(await h.seen(hers, beaId)).toBeNull();
    expect(await h.seen(mine, beaId)).toBe("hidden");

    await h.manual("2006-03-01", "0.9");
    expect([await h.seen(shared), await h.seen(shared, beaId)]).toEqual(["9000", "9000"]);
    expect(await h.seen(mine)).toBe("5000"); // on the same day one's own wins over the shared one
    expect(await h.seen(hers, beaId)).toBe("9000");
    // The worker sees every rate and picks the same.
    const worker = await withCtx(appOf(sql()), { householdId: h.householdId, worker: true }, (tx) => tx`select id, amount_chf::int as chf from transactions_chf`);
    expect(Object.fromEntries(worker.map((r) => [r.id, r.chf]))).toEqual({ [shared]: 9000, [mine]: 5000, [hers]: 9000 });

    const other = await household();
    expect(await other.value("2006-03-01")).toBeNull();
  });

  test("members read the synced history and cannot write it; the worker adds days and never changes them", async () => {
    const h = await household();
    const app = appOf(sql());
    await synced("2007-03-01", "0.9");
    const member = { householdId: h.householdId, userId: h.userId };
    const worker = { householdId: h.householdId, worker: true } as const;
    const insert = (date: string) => (tx: Parameters<Parameters<typeof withCtx>[2]>[0]) => tx`insert into fx_history (currency, date, rate, published_on, provider) values ('EUR', ${date}, 1, ${date}, 'ECB')`;
    expect((await withCtx(app, member, (tx) => tx`select 1 from fx_history where date = '2007-03-01'`)).length).toBe(1);
    expect((await app`select 1 from fx_history`).length).toBe(0); // no context
    await expect(withCtx(app, member, insert("2007-03-02"))).rejects.toThrow("row-level security");
    await withCtx(app, worker, insert("2007-03-02"));
    for (const ctx of [member, worker]) {
      await expect(withCtx(app, ctx, (tx) => tx`update fx_history set rate = 2`)).rejects.toThrow("permission denied");
      await expect(withCtx(app, ctx, (tx) => tx`delete from fx_history`)).rejects.toThrow("permission denied");
    }
  });

  test("API: enter, list, replace and delete rates; private ones stay their author's", async () => {
    const call = make(sql());
    const [ann, bea] = [`fx-ann-${n}`, `fx-bea-${n++}`];
    await asOwner(sql(), ann);
    await asOwner(sql(), bea);
    expect((await call(ann, "POST", "/household/members", { username: bea })).status).toBe(201);

    const put = (who: string, body: object) => call(who, "PUT", "/fx/rates", body);
    const list = async (who: string) => (await call(who, "GET", "/fx/rates")).json.rates.map((r: any) => [r.currency, r.date, r.rate, r.private]);
    const shared = await put(ann, { currency: "EUR", date: "2025-03-03", rate: "0.9500" });
    expect(shared.status).toBe(200);
    expect((await put(ann, { currency: "EUR", date: "2025-03-03", rate: "0.96" })).json.id).toBe(shared.json.id);
    const own = await put(ann, { currency: "EUR", date: "2025-03-03", rate: "0.5", private: true });
    expect(own.json.id).not.toBe(shared.json.id);
    expect((await put(bea, { currency: "USD", date: "04.03.2025", rate: "0.8" })).status).toBe(200);
    expect(await list(ann)).toEqual([["EUR", "2025-03-03", expect.any(String), expect.any(Boolean)], ["EUR", "2025-03-03", expect.any(String), expect.any(Boolean)], ["USD", "2025-03-04", "0.8", false]]);
    expect((await list(ann)).map((r: unknown[]) => r[2]).sort()).toEqual(["0.5", "0.8", "0.96"]);
    expect(await list(bea)).toEqual([["EUR", "2025-03-03", "0.96", false], ["USD", "2025-03-04", "0.8", false]]);

    for (const bad of [
      { currency: "CHF", date: "2025-03-03", rate: "1" },
      { currency: "JPY", date: "2025-03-03", rate: "1" },
      { currency: "EUR", date: "2999-01-01", rate: "1" },
      { currency: "EUR", date: "2025-02-30", rate: "1" },
      { currency: "EUR", date: "2025-03-03", rate: 0.9 },
      { currency: "EUR", date: "2025-03-03", rate: "0" },
      { currency: "EUR", date: "2025-03-03", rate: "-1" },
      { currency: "EUR", date: "2025-03-03", rate: "1", private: "yes" },
      {},
    ])
      expect(await put(ann, bad)).toMatchObject({ status: 400, json: { code: "invalid" } });

    expect((await call(bea, "DELETE", `/fx/rates/${own.json.id}`)).status).toBe(404);
    expect((await call(ann, "DELETE", "/fx/rates/nonsense")).status).toBe(404);
    expect((await call(bea, "DELETE", `/fx/rates/${shared.json.id}`)).status).toBe(200);
    expect((await call(ann, "DELETE", `/fx/rates/${own.json.id}`)).status).toBe(200);
    expect(await list(ann)).toEqual([["USD", "2025-03-04", "0.8", false]]);
  });

  test("API: the newest synced day per currency is listed", async () => {
    const call = make(sql());
    await synced("2030-01-02", "0.91", "2030-01-01", "GBP");
    await synced("2030-01-01", "0.9", "2030-01-01", "GBP");
    const r = await call(`fx-sync-${n++}`, "GET", "/fx/rates");
    expect(r.json.synced.find((s: any) => s.currency === "GBP")).toEqual({ currency: "GBP", date: "2030-01-02", rate: "0.91", publishedOn: "2030-01-01", provider: "ECB" });
  });

  test("a household that holds rates is not empty: its only member is not moved away from them", async () => {
    const call = make(sql());
    const [ann, bea] = [`fx-move-ann-${n}`, `fx-move-bea-${n++}`];
    await asOwner(sql(), ann);
    await asOwner(sql(), bea);
    expect((await call(bea, "PUT", "/fx/rates", { currency: "EUR", date: "2025-03-03", rate: "0.9", private: true })).status).toBe(200);
    expect(await call(ann, "POST", "/household/members", { username: bea })).toMatchObject({ status: 409, json: { code: "other_household" } });
  });
});
