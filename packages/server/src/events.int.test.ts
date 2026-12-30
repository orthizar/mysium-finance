import { db, migrate, type Extracted, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { addFile, appOf, asOwner, categoriseHousehold, hid, integration, migrateBefore, ownerMiddleware, parseFile, type Db } from "./int-support";
import { bookingRoutes } from "./routes/bookings";
import { eventDeps, eventRoute, sourceRoutes } from "./routes/events";
import { accountRoutes } from "./routes/accounts";
import { fileRoutes } from "./routes/files";
import { money } from "./routes/money";
import { ingestRoute, sqlDeps, tokenRoutes, RateLimiter } from "./routes/tokens";
import { workerRun } from "./scope";
import { settle } from "./settle";

// RFC 0010 over real Postgres and row-level security: money is counted once, whatever arrives first.
// Synthetic data only.

const IBAN = "CH9300762011623852957";
const DAY = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 8) + "10"; // within the accepted age
const at = (n: number) => new Date(Date.parse(DAY) + n * 86_400_000).toISOString().slice(0, 10);
const MONTH = DAY.slice(0, 7);
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] }, ocr: false });

type Line = [day: number, amount: number, text: string, purchase?: number];
const statement = (lines: Line[], from = -9, to = 18, account = IBAN) =>
  ({
    kind: "account",
    account,
    reconciled: true,
    checks: [{ name: "totals", ok: true, expected: 0, actual: 0 }],
    opening: 100000,
    closing: 100000 + lines.reduce((n, l) => n + l[1], 0),
    periodStart: at(from),
    periodEnd: at(to),
    txns: lines.map(([d, amount, text, purchase]) => ({ date: at(d), amount, text, details: [], boxes: [], ...(purchase === undefined ? {} : { purchaseDate: at(purchase) }) })),
  }) as unknown as ParsedDoc;

function world(database: Db) {
  const sql = database.sql;
  const api = new Hono<Env>();
  api.use("*", ownerMiddleware(sql));
  for (const r of [tokenRoutes(), fileRoutes(), money(), bookingRoutes(), sourceRoutes(), accountRoutes()]) api.route("/v1", r);
  const open = new Hono();
  open.route("/", ingestRoute(sqlDeps(appOf(sql))));
  open.route("/", eventRoute(eventDeps(appOf(sql)), "synthetic-secret", new RateLimiter(1000, 60_000)));

  const call = async (owner: string, method: string, path: string, body?: unknown) => {
    const res = await api.request(`/v1${path}`, { method, headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const ok = async (owner: string, method: string, path: string, body?: unknown) => {
    const r = await call(owner, method, path, body);
    expect({ path, status: r.status, ...(r.status < 300 ? {} : { body: r.json }) }).toEqual({ path, status: r.status < 300 ? r.status : 200 });
    return r.json;
  };
  const tokens = new Map<string, string>();
  const tokenOf = async (owner: string) => {
    if (!tokens.has(owner)) tokens.set(owner, (await ok(owner, "POST", "/tokens", { name: "Phone", scope: "events" })).token);
    return tokens.get(owner)!;
  };
  const send = async (token: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await open.request("/api/events", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  /** A card payment of `owner`, `n` days after the base day. */
  const pay = async (owner: string, amount: string, merchant: string, n = 0, time = "12:00:00", card = "Muster Card", currency?: string) =>
    send(await tokenOf(owner), { source: "wallet", occurredAt: `${at(n)}T${time}+01:00`, amount, merchant, card, ...(currency && { currency }) });

  const file = (owner: string, name: string) => addFile(sql, owner, name, "rep", "application/pdf", owner + name);
  const parse = (id: string, d: ParsedDoc) => parseFile(sql, id, extract, () => d);
  const upload = async (owner: string, d: ParsedDoc, name = "konto.pdf") => {
    const id = await file(owner, name);
    await parse(id, d);
    return id;
  };
  const rows = async (owner: string) =>
    (await sql`select t.id, t.file_id is null as phone, t.held, t.amount::int as amount, t.text, t.counterparty, t.category_id as cat, t.private_to is not null as private, t.booking_date::text as date
      from transactions t where t.household_id = ${hid(sql, owner)} order by t.booking_date, t.amount, t.dedupe_key`).map((r) => ({ ...r })) as unknown as { id: string; phone: boolean; held: string | null; amount: number; text: string; counterparty: string; cat: string | null; private: boolean; date: string }[];
  /** What a list shows, briefly: `file` or `phone`, held, amount, name. */
  const brief = async (owner: string) => (await rows(owner)).map((r) => `${r.phone ? "phone" : "file"}${r.held ? `(${r.held})` : ""} ${r.amount} ${r.counterparty}`);
  /** Money out as the spending views say it (net of paybacks); the list agrees when nothing is paid back. */
  const spent = async (owner: string) => {
    const list = await ok(owner, "GET", `/bookings?size=100`);
    const spending = await ok(owner, "GET", `/spending?from=2000-01&to=2100-01`);
    const monthly = await ok(owner, "GET", `/summary/monthly`);
    const net = 0 - spending.rows.reduce((a: number, r: any) => a + Number(r.amount), 0);
    const links = await sql`select count(*)::int n from reimbursements where household_id = ${(await asOwner(sql, owner)).householdId}`;
    if (!links[0]!.n) expect(net).toBe(Number(list.out));
    // The month view counts the same bookings (uncategorised money is spending there only once categorised).
    expect(monthly.months.reduce((a: number, m: any) => a + Number(m.spending ?? 0), 0)).toBeLessThanOrEqual(Number(list.out));
    return net;
  };
  const assign = async (owner: string, card = "Muster Card", number = IBAN) => {
    const [a] = await sql`select id from accounts where household_id = ${(await asOwner(sql, owner)).householdId} and number = ${number}`;
    await ok(owner, "PUT", "/events/cards", { source: "wallet", card, accountId: a!.id });
    return a!.id as string;
  };
  /** An account with no bookings yet and the owner's card on it. */
  const setup = async (owner: string) => {
    const { householdId } = await asOwner(sql, owner);
    await sql`insert into accounts (household_id, kind, number) values (${householdId}, 'account', ${IBAN}) on conflict do nothing`;
    await assign(owner);
  };
  const sources = async (owner: string) => sql`select id, kind, transaction_id, separate, dismissed_at, merchant from booking_sources where household_id = ${hid(sql, owner)} order by kind, date, created_at`;
  const eventOf = async (owner: string, merchant: string) => (await sql`select id from booking_sources where household_id = ${hid(sql, owner)} and kind = 'wallet' and merchant = ${merchant}`)[0]!.id as string;
  const idOf = async (owner: string, name: string) => (await rows(owner)).find((r) => r.counterparty === name)!.id;
  return { sql, api, call, ok, send, pay, tokenOf, file, parse, upload, rows, brief, spent, assign, setup, sources, eventOf, idOf };
}

integration("events: the endpoint and its token", (database) => {
  test("only an events token reaches it, and that token reaches nothing else", async () => {
    const w = world(database());
    await w.setup("t-anna");
    const events = await w.tokenOf("t-anna");
    const upload = (await w.ok("t-anna", "POST", "/tokens", { name: "Share" })).token;
    expect((await w.send(upload, { source: "wallet" })).status).toBe(401);
    const res = new Hono();
    res.route("/", ingestRoute(sqlDeps(appOf(w.sql))));
    const form = new FormData();
    form.append("file", new File(["x"], "a.pdf"));
    expect((await res.request("/api/ingest", { method: "POST", headers: { authorization: `Bearer ${events}` }, body: form })).status).toBe(401);
    expect((await w.call("t-anna", "POST", "/tokens", { name: "x", scope: "admin" })).status).toBe(400);
  });

  test("what is not understood is counted and not stored; large bodies are refused", async () => {
    const w = world(database());
    await w.setup("t-bad");
    const t = await w.tokenOf("t-bad");
    const good = { source: "wallet", occurredAt: `${at(0)}T12:00:00+01:00`, amount: "1.00", merchant: "Kiosk", card: "Muster Card" };
    for (const bad of [{ ...good, amount: "0.00" }, { ...good, amount: 12.5 }, { ...good, amount: "1,234" }, { ...good, occurredAt: "yesterday" }]) expect((await w.send(t, bad)).status).toBe(400);
    expect((await w.send(t, { ...good, source: "banking" })).status).toBe(400);
    expect((await w.send(t, "x".repeat(5000))).status).toBe(413);
    // Without a live token nothing of the body is read, however large.
    expect((await w.send("mf_unknown", "x".repeat(5000))).status).toBe(401);
    expect(await w.rows("t-bad")).toEqual([]);
    expect((await w.ok("t-bad", "GET", "/events/cards")).discarded).toEqual({ wallet: 4 });
  });

  test("a retry is stored once, by key or by content; two equal payments at different times stay two", async () => {
    const w = world(database());
    await w.setup("t-retry");
    const t = await w.tokenOf("t-retry");
    const body = { source: "wallet", occurredAt: `${at(0)}T12:00:00+01:00`, amount: "CHF 12.50", merchant: "Pizzeria Roma", card: "Muster Card" };
    expect((await w.send(t, body)).json.duplicate).toBe(false);
    expect((await w.send(t, body)).json.duplicate).toBe(true);
    await w.send(t, body, { "idempotency-key": "abc" });
    expect((await w.send(t, { ...body, amount: "13.00" }, { "idempotency-key": "abc" })).json.duplicate).toBe(true);
    expect((await w.rows("t-retry")).length).toBe(2);
  });

  test("an event waits for its card's account, then counts, private to its sender", async () => {
    const w = world(database());
    const { householdId } = await asOwner(w.sql, "t-card");
    const r = await w.pay("t-card", "12.50", "Pizzeria Roma");
    expect(r.json).toMatchObject({ waiting: true });
    expect(await w.rows("t-card")).toEqual([]);
    await w.sql`insert into accounts (household_id, kind, number) values (${householdId}, 'account', ${IBAN})`;
    expect((await w.ok("t-card", "GET", "/events/cards")).cards).toMatchObject([{ card: "Muster Card", waiting: 1, accountId: null }]);
    await w.assign("t-card");
    expect((await w.rows("t-card")).map((x) => [x.phone, x.amount, x.private, x.date, x.held])).toEqual([[true, -1250, true, at(0), null]]);
    expect(await w.spent("t-card")).toBe(1250);
    const list = await w.ok("t-card", "GET", "/bookings");
    expect(list).toMatchObject({ unconfirmed: "1250" });
    expect(list.rows[0]).toMatchObject({ unconfirmed: true, sources: ["wallet"] });
    // A balance has no phone events in it, and the job queue got a categorise.
    expect((await w.ok("t-card", "GET", `/bookings/balance?month=${MONTH}`)).days).toEqual([]);
    expect((await w.sql`select count(*)::int n from jobs where kind = 'categorise' and household_id = ${householdId}`)[0]!.n).toBeGreaterThan(0);
  });
});

integration("events: matching, in every order", (database) => {
  const orders = ["phone first", "statement first"] as const;
  for (const order of orders) {
    test(`${order}: a line confirms the event, one booking is counted once`, async () => {
      const w = world(database());
      const owner = `m-${order.split(" ")[0]}`;
      await w.setup(owner);
      const doc = statement([[1, -1250, "KAUF Pizzeria", 0]]);
      if (order === "phone first") await w.pay(owner, "12.50", "Pizzeria Roma");
      const id = await w.upload(owner, doc);
      if (order === "statement first") await w.pay(owner, "12.50", "Pizzeria Roma");
      expect((await w.rows(owner)).length).toBe(1);
      expect(await w.spent(owner)).toBe(1250);
      expect((await w.ok(owner, "GET", "/bookings")).unconfirmed).toBe("0");
      expect((await w.sources(owner)).map((s) => s.kind)).toEqual(["statement", "wallet"]);
      // The bank's text stays; the phone's name is private, and so is not put on a shared booking.
      expect((await w.rows(owner))[0]).toMatchObject({ phone: false, text: "KAUF Pizzeria", private: false });
      expect((await w.rows(owner))[0]!.counterparty).not.toBe("Pizzeria Roma");
      // Re-reading the file any number of times changes nothing.
      await w.parse(id, doc);
      await w.parse(id, doc);
      expect((await w.rows(owner)).length).toBe(1);
      expect(await w.spent(owner)).toBe(1250);
      expect((await w.sources(owner)).map((s) => s.kind)).toEqual(["statement", "wallet"]);
      // A second statement of the same period under another name adds nothing.
      await w.upload(owner, doc, "copy.pdf");
      expect(await w.spent(owner)).toBe(1250);
    });
  }

  test("two equal purchases stay two, before and after the statement", async () => {
    const w = world(database());
    await w.setup("m-two");
    await w.pay("m-two", "5.00", "Kaffee", 0, "08:00:00");
    await w.pay("m-two", "5.00", "Kaffee", 0, "16:00:00");
    expect(await w.spent("m-two")).toBe(1000);
    await w.upload("m-two", statement([[1, -500, "KAUF Kaffee", 0], [1, -500, "KAUF Kaffee", 0]]));
    expect((await w.rows("m-two")).map((r) => r.phone)).toEqual([false, false]);
    expect(await w.spent("m-two")).toBe(1000);
  });

  test("two equal purchases, one on the statement so far: still two", async () => {
    const w = world(database());
    await w.setup("m-half");
    await w.pay("m-half", "5.00", "Kaffee", 0);
    await w.pay("m-half", "5.00", "Kaffee", 17);
    await w.upload("m-half", statement([[1, -500, "KAUF Kaffee", 0]]));
    expect(await w.spent("m-half")).toBe(1000);
  });

  test("the same amount on different days pairs by day", async () => {
    const w = world(database());
    await w.setup("m-days");
    for (const n of [0, 1, 2]) await w.pay("m-days", "5.50", `Shop ${n}`, n);
    await w.upload("m-days", statement([0, 1, 2].map((n) => [n, -550, `KAUF ${n}`, n] as Line)));
    expect((await w.rows("m-days")).length).toBe(3);
    expect(await w.spent("m-days")).toBe(1650);
    const pairs = await w.sql`select s.merchant, t.text from booking_sources s join transactions t on t.id = s.transaction_id where s.kind = 'wallet' and s.household_id = ${hid(w.sql, "m-days")} order by s.merchant`;
    expect(pairs.map((p) => `${p.merchant}/${p.text}`)).toEqual(["Shop 0/KAUF 0", "Shop 1/KAUF 1", "Shop 2/KAUF 2"]);
  });

  test("ambiguous: lines that differ are not guessed; counted once; merge and split are reversible", async () => {
    const w = world(database());
    const o = "m-amb";
    await w.setup(o);
    await w.pay(o, "20.00", "Muster Laden");
    await w.upload(o, statement([[3, -2000, "Zahlung A"], [4, -2000, "Zahlung B"]]));
    expect(await w.brief(o)).toEqual(["phone(duplicate) -2000 Muster Laden", "file -2000 Zahlung A", "file -2000 Zahlung B"]);
    expect(await w.spent(o)).toBe(4000);
    const booking = await w.idOf(o, "Muster Laden");
    const detail = await w.ok(o, "GET", `/transactions/${booking}`);
    expect(detail.transaction).toMatchObject({ held: "duplicate", unconfirmed: true });
    expect(detail.merge.map((l: any) => l.text)).toEqual(["Zahlung A", "Zahlung B"]);
    const event = await w.eventOf(o, "Muster Laden");
    await w.ok(o, "POST", `/sources/${event}/merge`, { transactionId: detail.merge[1].id });
    expect(await w.brief(o)).toEqual(["file -2000 Zahlung A", "file -2000 Zahlung B"]);
    expect(await w.spent(o)).toBe(4000);
    // Split: the person says it was another payment, so three count, and it stays so.
    await w.ok(o, "POST", `/sources/${event}/split`);
    expect(await w.spent(o)).toBe(6000);
    await w.pay(o, "1.00", "Anderes");
    expect((await w.brief(o)).filter((b) => b.startsWith("phone "))).toContain("phone -2000 Muster Laden");
    // And back again.
    await w.ok(o, "POST", `/sources/${event}/merge`, { transactionId: detail.merge[0].id });
    // The extra payment the statement does not contain does not count.
    expect(await w.spent(o)).toBe(4000);
    // A line takes one event only.
    await w.pay(o, "20.00", "Zweite", 0, "13:00:00");
    const other = await w.eventOf(o, "Zweite");
    expect((await w.call(o, "POST", `/sources/${other}/merge`, { transactionId: detail.merge[0].id })).status).toBe(409);
  });

  test("covered and not contained: stops counting until the person keeps or deletes it", async () => {
    const w = world(database());
    const o = "m-unc";
    await w.setup(o);
    await w.pay(o, "7.00", "Bar Fehlt", 0);
    await w.pay(o, "8.00", "Bar Weg", 0, "13:00:00");
    // A statement that does not reach a week past the day proves nothing.
    await w.upload(o, statement([], -9, 3), "early.pdf");
    expect(await w.spent(o)).toBe(1500);
    await w.upload(o, statement([], 4, 9), "late.pdf");
    expect((await w.rows(o)).map((r) => r.held)).toEqual(["uncovered", "uncovered"]);
    expect(await w.spent(o)).toBe(0);
    // Nor are they money that went to a merchant.
    expect((await w.ok(o, "GET", "/spending?from=2000-01&to=2100-01")).merchants).toEqual([]);
    // Listed, but a spreadsheet summing the export does not get them.
    expect((await w.ok(o, "GET", "/bookings")).total).toBe(2);
    expect((await (await w.api.request("/v1/bookings/export", { headers: { "x-owner": o } })).text()).trim().split("\r\n")).toHaveLength(1);
  }, 20_000);

  test("keep counts it again; delete removes it and a retry does not bring it back", async () => {
    const w = world(database());
    const o = "m-keep";
    await w.setup(o);
    await w.upload(o, statement([], -9, 18));
    await w.pay(o, "7.00", "Bar Fehlt");
    await w.pay(o, "8.00", "Bar Weg", 0, "13:00:00");
    expect(await w.spent(o)).toBe(0);
    await w.ok(o, "POST", `/sources/${await w.eventOf(o, "Bar Fehlt")}/keep`);
    await w.ok(o, "DELETE", `/sources/${await w.eventOf(o, "Bar Weg")}`);
    expect(await w.brief(o)).toEqual(["phone -700 Bar Fehlt"]);
    expect(await w.spent(o)).toBe(700);
    expect((await w.pay(o, "8.00", "Bar Weg", 0, "13:00:00")).json.duplicate).toBe(true);
    expect((await w.rows(o)).length).toBe(1);
  });

  test("a foreign-currency event is listed, not counted, and matched only by the person", async () => {
    const w = world(database());
    const o = "m-eur";
    await w.setup(o);
    await w.pay(o, "10.00", "Cafe Paris", 0, "12:00:00", "Muster Card", "EUR");
    expect((await w.rows(o))[0]).toMatchObject({ held: "foreign" });
    expect(await w.spent(o)).toBe(0);
    await w.upload(o, statement([[1, -970, "KAUF PARIS", 0], [2, -1000, "KAUF CHF", 0]]));
    expect((await w.rows(o)).length).toBe(3);
    expect(await w.spent(o)).toBe(1970);
    const event = await w.eventOf(o, "Cafe Paris");
    expect((await w.call(o, "POST", `/sources/${event}/keep`)).status).toBe(409);
    await w.ok(o, "POST", `/sources/${event}/merge`, { transactionId: await w.idOf(o, "KAUF PARIS") });
    expect((await w.rows(o)).length).toBe(2);
    expect(await w.spent(o)).toBe(1970);
  });
});

integration("events: deletion, re-reading and what a person entered", (database) => {
  test("deleting the statement leaves the event unconfirmed with the category, link and count", async () => {
    const w = world(database());
    const o = "d-del";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const [booking] = await w.rows(o);
    await w.ok(o, "POST", `/transactions/${booking!.id}/category`, { category: "food.restaurants" });
    await w.upload(o, statement([[2, 4000, "TWINT MUSTER ANNA"]], -9, 3), "back.pdf");
    const income = await w.idOf(o, "TWINT MUSTER ANNA");
    await w.ok(o, "POST", `/transactions/${booking!.id}/reimbursements`, { incomeId: income });
    expect(await w.spent(o)).toBe(4000);
    // Confirmed: category and payback move to the statement line.
    const konto = await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]]));
    const linked = async () => (await w.sql`select e.text, e.category_id as cat from reimbursements r join transactions e on e.id = r.expense_id where r.household_id = ${hid(w.sql, o)}`).map((r) => `${r.text} ${r.cat}`);
    expect(await linked()).toEqual(["KAUF Roma food.restaurants"]);
    expect(await w.spent(o)).toBe(4000);
    // Deleted: the event is unconfirmed again, and keeps both.
    await w.ok(o, "DELETE", `/files/${konto}`);
    expect(await w.brief(o)).toContain("phone -8000 Pizzeria Roma");
    expect(await linked()).toEqual(["Pizzeria Roma food.restaurants"]);
    expect(await w.spent(o)).toBe(4000);
    // And uploading it again confirms it again, once.
    await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]]), "again.pdf");
    expect((await w.rows(o)).filter((r) => r.amount === -8000).length).toBe(1);
    expect(await linked()).toEqual(["KAUF Roma food.restaurants"]);
    expect(await w.spent(o)).toBe(4000);
  });

  test("a re-read that loses the line brings the event back, with the newest category; a later read takes it", async () => {
    const w = world(database());
    const o = "d-reparse";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const id = await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]]));
    const line = await w.idOf(o, "KAUF Roma");
    await w.ok(o, "POST", `/transactions/${line}/category`, { category: "food.restaurants" });
    await w.parse(id, statement([[1, -100, "Gebuehr"]]));
    let [ev] = (await w.rows(o)).filter((r) => r.phone);
    expect(ev).toMatchObject({ cat: "food.restaurants", held: "uncovered" });
    await w.ok(o, "POST", `/transactions/${ev!.id}/category`, { category: "food.groceries" });
    await w.parse(id, statement([[1, -8000, "KAUF Roma", 0]]));
    expect((await w.rows(o)).map((r) => [r.phone, r.amount, r.cat])).toEqual([[false, -8000, "food.groceries"]]);
    expect(await w.spent(o)).toBe(8000);
  });

  test("a payback linked to an unconfirmed booking survives a re-read of the payback's file", async () => {
    const w = world(database());
    const o = "d-link";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const back = statement([[2, 4000, "TWINT MUSTER ANNA"]], -9, 3);
    const file = await w.upload(o, back);
    await w.ok(o, "POST", `/transactions/${await w.idOf(o, "Pizzeria Roma")}/reimbursements`, { incomeId: await w.idOf(o, "TWINT MUSTER ANNA") });
    await w.parse(file, back);
    expect((await w.sql`select count(*)::int n from reimbursements where household_id = ${hid(w.sql, o)}`)[0]!.n).toBe(1);
    expect(await w.spent(o)).toBe(4000);
  });

  test("a file of a scan, a CSV or camt.053 confirms an event the same way", async () => {
    const w = world(database());
    const o = "d-kind";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const id = await w.file(o, "export.csv");
    const { householdId } = await asOwner(w.sql, o);
    await w.sql`update files set kind = 'csv' where id = ${id}`;
    await w.sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) select ${householdId}, id, ${id}, ${at(1)}, -8000, 'Roma', 'csv-1' from accounts where household_id = ${householdId}`;
    await workerRun(appOf(w.sql), householdId)((tx) => db(tx).transaction((d) => settle(d, householdId)));
    expect((await w.sources(o)).map((s) => s.kind)).toEqual(["csv", "wallet"]);
    expect(await w.spent(o)).toBe(8000);
  });

  test("changed wording on a re-read keeps one booking", async () => {
    const w = world(database());
    const o = "d-word";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const id = await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]]));
    await w.sql`update parses set parser_version = 'older' where file_id = ${id} and current`;
    await w.parse(id, statement([[1, -8000, "Kauf Pizzeria Roma Bern", 0]]));
    expect((await w.rows(o)).length).toBe(1);
    expect(await w.spent(o)).toBe(8000);
  });

  test("an applied receipt follows the booking both ways and is one of its sources", async () => {
    const w = world(database());
    const o = "d-receipt";
    await w.setup(o);
    const me = await asOwner(w.sql, o);
    await w.sql`update accounts set private_to = ${me.userId} where household_id = ${me.householdId}`;
    await w.pay(o, "80.00", "Pizzeria Roma");
    const [booking] = await w.rows(o);
    const photo = await w.file(o, "beleg.jpg");
    const { householdId, userId } = await asOwner(w.sql, o);
    await w.sql`insert into receipts (household_id, private_to, file_id, transaction_id, account_id, status, total, merchant, provider, model, prompt_version, items)
      select ${householdId}, ${userId}, ${photo}, t.id, t.account_id, 'applied', 8000, 'Pizzeria Roma', 'p', 'm', 'v', '[{"name":"Pizza","amount":8000,"categoryId":null}]'::jsonb from transactions t where t.id = ${booking!.id}`;
    const kinds = async () => (await w.sql`select kind from booking_sources where household_id = ${householdId} and transaction_id is not null order by kind`).map((r) => r.kind);
    expect(await kinds()).toEqual(["receipt", "wallet"]);
    const konto = await w.file(o, "konto.pdf");
    await w.sql`update files set uploaded_by = ${userId} where id = ${konto}`;
    await w.parse(konto, statement([[1, -8000, "KAUF Roma", 0]]));
    expect(await kinds()).toEqual(["receipt", "statement", "wallet"]);
    await w.ok(o, "DELETE", `/files/${konto}`);
    expect(await kinds()).toEqual(["receipt", "wallet"]);
    expect((await w.sql`select transaction_id from receipts where file_id = ${photo}`)[0]!.transaction_id).toBe((await w.rows(o))[0]!.id);
    expect(await w.spent(o)).toBe(8000);
  });

  test("revoking a token can remove what it created; the statement booking stays", async () => {
    const w = world(database());
    const o = "d-revoke";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    await w.pay(o, "3.00", "Kiosk");
    await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]], -9, 3));
    const [t] = (await w.ok(o, "GET", "/tokens")).tokens;
    await w.ok(o, "DELETE", `/tokens/${t.id}?remove=1`);
    expect(await w.brief(o)).toHaveLength(1);
    expect((await w.sources(o)).map((s) => s.kind)).toEqual(["statement"]);
    expect(await w.spent(o)).toBe(8000);
  });

  test("the confirmation of a payment is a source of the one booking it names", async () => {
    const w = world(database());
    const o = "d-conf";
    await w.setup(o);
    const confirmation = { kind: "evidence", doc: "payment_confirmation", date: at(1), fields: { payments: 1, total: 8000, recipient: "Pizzeria Roma" }, boxes: [], checks: [], reconciled: true, txns: [], holdings: [], trades: [] } as unknown as ParsedDoc;
    const conf = await w.upload(o, confirmation, "cre.pdf");
    await w.upload(o, statement([[1, -8000, "Zahlung"]]));
    const kinds = async () => (await w.sources(o)).map((s) => s.kind);
    expect(await kinds()).toEqual(["confirmation", "statement"]);
    await w.ok(o, "DELETE", `/files/${conf}`);
    expect(await kinds()).toEqual(["statement"]);
  });

  test("the worker's settle job is idempotent", async () => {
    const w = world(database());
    const o = "d-job";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]]));
    const before = await w.rows(o);
    const { householdId } = await asOwner(w.sql, o);
    await workerRun(appOf(w.sql), householdId)((tx) => db(tx).transaction((d) => settle(d, householdId)));
    expect(await w.rows(o)).toEqual(before);
  });
});

integration("events: upgrading a database that has bookings", (database) => {
  test("026 backfills a source for every booking and applied receipt, changing nothing else", async () => {
    const { sql, owner } = database();
    await migrateBefore(owner, "026");
    const [h] = await sql`insert into households (name, legacy_owner) values ('up', 'up') returning id`;
    const [u] = await sql`insert into users (username) values ('up') returning id`;
    const file = async (n: string, kind: string) => (await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${h!.id}, ${n}, ${n}, 'x', 1, ${kind}) returning id`)[0]!.id as string;
    const [a] = await sql`insert into accounts (household_id, kind, number) values (${h!.id}, 'account', ${IBAN}) returning id`;
    const txn = async (f: string, n: number) => (await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h!.id}, ${a!.id}, ${f}, '2025-01-10', ${-n}, 'Pizzeria Roma', ${"k" + n}) returning id`)[0]!.id as string;
    const pdf = await txn(await file("a.pdf", "rep"), 100);
    await txn(await file("b.xml", "camt053"), 200);
    await txn(await file("c.csv", "csv"), 300);
    await sql`insert into receipts (household_id, file_id, transaction_id, status, total, provider, model, prompt_version) values (${h!.id}, ${await file("r.jpg", "receipt")}, ${pdf}, 'applied', 100, 'p', 'm', 'v')`;
    await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${h!.id}, ${u!.id}, 'old', 'h')`;
    const snapshot = async () => (await sql`select id, file_id, amount::text, text, counterparty from transactions order by amount`).map((r) => ({ ...r }));
    const before = await snapshot();
    await migrate(owner);
    expect(await snapshot()).toEqual(before);
    expect((await sql`select kind, amount::text from booking_sources order by amount, kind`).map((r) => `${r.kind} ${r.amount}`)).toEqual(["receipt -100", "statement -100", "camt053 -200", "csv -300"]);
    expect((await sql`select scope from ingest_tokens`)[0]!.scope).toBe("upload");
    expect((await sql`select count(*)::int n from transactions where held is not null`)[0]!.n).toBe(0);
  });
}, { migrate: false });

integration("events: review findings", (database) => {
  test("a line the person chose stays chosen when its file is read again, also with another amount", async () => {
    const w = world(database());
    const o = "f-tip";
    await w.setup(o);
    await w.pay(o, "20.00", "Muster Laden");
    const doc = statement([[1, -2200, "KAUF mit Trinkgeld"]]);
    const id = await w.upload(o, doc);
    await w.ok(o, "POST", `/sources/${await w.eventOf(o, "Muster Laden")}/merge`, { transactionId: await w.idOf(o, "KAUF mit Trinkgeld") });
    await w.parse(id, doc);
    expect((await w.rows(o)).map((r) => [r.phone, r.amount])).toEqual([[false, -2200]]);
    expect(await w.spent(o)).toBe(2200);
    // Worded differently by a newer parser: still the one line of that day and amount.
    await w.sql`update parses set parser_version = 'older' where file_id = ${id} and current`;
    await w.parse(id, statement([[1, -2200, "Kauf mit Trinkgeld Bern"]]));
    expect((await w.rows(o)).length).toBe(1);
    expect(await w.spent(o)).toBe(2200);
    // Gone with its file, back with it.
    await w.ok(o, "DELETE", `/files/${id}`);
    expect((await w.rows(o)).map((r) => [r.phone, r.amount])).toEqual([[true, -2000]]);
    await w.upload(o, doc, "again.pdf");
    expect((await w.rows(o)).map((r) => [r.phone, r.amount])).toEqual([[false, -2200]]);
  });

  test("of two lines that differ, the chosen one is taken again", async () => {
    const w = world(database());
    const o = "f-pick";
    await w.setup(o);
    await w.pay(o, "20.00", "Muster Laden");
    const doc = statement([[3, -2000, "Zahlung A"], [4, -2000, "Zahlung B"]]);
    const id = await w.upload(o, doc);
    await w.ok(o, "POST", `/sources/${await w.eventOf(o, "Muster Laden")}/merge`, { transactionId: await w.idOf(o, "Zahlung B") });
    await w.parse(id, doc);
    expect(await w.brief(o)).toEqual(["file -2000 Zahlung A", "file -2000 Zahlung B"]);
    const [on] = await w.sql`select t.text from booking_sources s join transactions t on t.id = s.transaction_id where s.kind = 'wallet' and s.household_id = ${hid(w.sql, o)}`;
    expect(on!.text).toBe("Zahlung B");
  });

  test("a private receipt is never published by a shared statement line: its split waits for the person", async () => {
    const w = world(database());
    const o = "f-receipt";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const [booking] = await w.rows(o);
    const { householdId, userId } = await asOwner(w.sql, o);
    const photo = await w.file(o, "beleg.jpg");
    await w.sql`update files set private_to = ${userId} where id = ${photo}`;
    await w.sql`insert into receipts (household_id, private_to, file_id, transaction_id, account_id, status, total, provider, model, prompt_version)
      select ${householdId}, ${userId}, ${photo}, t.id, t.account_id, 'applied', 8000, 'p', 'm', 'v' from transactions t where t.id = ${booking!.id}`;
    await w.upload(o, statement([[1, -8000, "KAUF Roma", 0]]));
    const [r] = await w.sql`select r.status, r.transaction_id, r.private_to, f.private_to as file from receipts r join files f on f.id = r.file_id where r.file_id = ${photo}`;
    expect({ ...r }).toEqual({ status: "review", transaction_id: null, private_to: userId, file: userId });
    expect(await w.spent(o)).toBe(8000);
  });

  test("sharing an account does not publish the receipt on a phone booking", async () => {
    const w = world(database());
    const o = "f-toggle";
    await w.setup(o);
    await w.pay(o, "80.00", "Pizzeria Roma");
    const [booking] = await w.rows(o);
    const { householdId, userId } = await asOwner(w.sql, o);
    const [a] = await w.sql`select id from accounts where household_id = ${householdId}`;
    const photo = await w.file(o, "beleg.jpg");
    await w.sql`update files set private_to = ${userId} where id = ${photo}`;
    await w.sql`insert into receipts (household_id, private_to, file_id, transaction_id, account_id, status, total, provider, model, prompt_version)
      values (${householdId}, ${userId}, ${photo}, ${booking!.id}, ${a!.id}, 'applied', 8000, 'p', 'm', 'v')`;
    await w.ok(o, "PATCH", `/accounts/${a!.id}/privacy`, { private: true });
    await w.ok(o, "PATCH", `/accounts/${a!.id}/privacy`, { private: false });
    expect((await w.sql`select private_to from receipts where file_id = ${photo}`)[0]!.private_to).toBe(userId);
    expect((await w.sql`select private_to from files where id = ${photo}`)[0]!.private_to).toBe(userId);
  });

  for (const printed of [true, false]) {
    test(`today's payment is not moved onto yesterday's line (${printed ? "purchase date" : "booking date"} a day before)`, async () => {
      const w = world(database());
      const o = `f-yesterday-${printed}`;
      await w.setup(o);
      const yesterday: Line = printed ? [-1, -500, "KAUF Kaffee", -1] : [-1, -500, "KAUF Kaffee"];
      const id = await w.upload(o, statement([yesterday]));
      await w.pay(o, "5.00", "Kaffee");
      expect(await w.brief(o)).toEqual([expect.stringMatching(/^file -500/), "phone(duplicate) -500 Kaffee"]);
      // Today's own line arrives and takes it.
      await w.parse(id, statement([yesterday, [1, -500, "KAUF Kaffee", 0]]));
      const on = await w.sql`select t.booking_date::text as date from booking_sources s join transactions t on t.id = s.transaction_id where s.kind = 'wallet' and s.household_id = ${hid(w.sql, o)}`;
      expect(on.map((r) => r.date)).toEqual([at(1)]);
      expect(await w.spent(o)).toBe(1000);
    });
  }

  test("a new event re-checks only what it can change, not the whole history", async () => {
    const w = world(database());
    const o = "f-scope";
    await w.setup(o);
    await w.pay(o, "7.00", "Alt");
    await w.pay(o, "9.00", "Gebucht");
    await w.upload(o, statement([[1, -900, "KAUF Gebucht", 0]], -9, 3));
    // Marks no full pass would leave.
    await w.sql`update transactions set held = 'uncovered' where household_id = ${hid(w.sql, o)} and amount = -700`;
    await w.sql`update transactions set counterparty = 'unberuehrt' where household_id = ${hid(w.sql, o)} and amount = -900`;
    await w.pay(o, "5.00", "Neu");
    expect((await w.rows(o)).map((r) => [r.amount, r.held, r.counterparty === "unberuehrt"])).toEqual(expect.arrayContaining([[-700, "uncovered", false], [-900, null, true], [-500, null, false]]));
  });
});

integration("events: two members, private by default", (database) => {
  test("the other member sees neither the event nor its name, and may delete the shared statement", async () => {
    const w = world(database());
    await w.setup("p-ann");
    const ann = await asOwner(w.sql, "p-ann");
    // A second member of Ann's household.
    const ben = await asOwner(w.sql, "p-ben");
    await w.sql`delete from memberships where user_id = ${ben.userId}`;
    await w.sql`insert into memberships (household_id, user_id, role) values (${ann.householdId}, ${ben.userId}, 'member')`;
    await w.pay("p-ann", "80.00", "Geheime Bar");
    expect((await w.ok("p-ben", "GET", "/bookings")).total).toBe(0);
    const konto = await w.upload("p-ann", statement([[1, -8000, "KAUF Roma", 0]]));
    const seen = await w.ok("p-ben", "GET", "/bookings");
    expect(seen.total).toBe(1);
    expect(JSON.stringify(seen)).not.toContain("Geheime");
    const detail = await w.ok("p-ben", "GET", `/transactions/${seen.rows[0].id}`);
    expect(JSON.stringify(detail)).not.toContain("Geheime");
    const event = await w.eventOf("p-ann", "Geheime Bar");
    for (const [method, path] of [["POST", "split"], ["POST", "keep"], ["DELETE", ""]] as const) expect((await w.call("p-ben", method, `/sources/${event}${path && `/${path}`}`)).status).toBe(404);
    // Ben's own equal payment cannot take the line Ann's event holds; it is not counted twice either.
    await w.assign("p-ben");
    await w.pay("p-ben", "80.00", "Bens Kauf");
    expect((await w.ok("p-ben", "GET", "/bookings")).out).toBe("8000");
    await w.ok("p-ben", "DELETE", `/files/${konto}`);
    expect((await w.ok("p-ann", "GET", "/bookings")).out).toBe("8000");
    expect((await w.ok("p-ben", "GET", "/bookings")).out).toBe("8000");
    expect(JSON.stringify(await w.ok("p-ben", "GET", "/bookings"))).not.toContain("Geheime");
  });

  test("an account made private holds back the other member's event, without publishing or losing it", async () => {
    const w = world(database());
    await w.setup("q-ann");
    const ann = await asOwner(w.sql, "q-ann");
    const ben = await asOwner(w.sql, "q-ben");
    await w.sql`delete from memberships where user_id = ${ben.userId}`;
    await w.sql`insert into memberships (household_id, user_id, role) values (${ann.householdId}, ${ben.userId}, 'member')`;
    await w.assign("q-ben");
    await w.pay("q-ben", "9.00", "Bens Kauf");
    await w.pay("q-ann", "4.00", "Anns Kauf", 0, "13:00:00");
    const [a] = await w.sql`select id from accounts where household_id = ${ann.householdId}`;
    await w.ok("q-ann", "PATCH", `/accounts/${a!.id}/privacy`, { private: true });
    expect((await w.ok("q-ben", "GET", "/bookings")).out).toBe("0");
    expect((await w.ok("q-ann", "GET", "/bookings")).out).toBe("400");
    await w.ok("q-ann", "PATCH", `/accounts/${a!.id}/privacy`, { private: false });
    expect((await w.ok("q-ben", "GET", "/bookings")).out).toBe("900");
    expect((await w.ok("q-ann", "GET", "/bookings")).out).toBe("400");
  });
});

integration("events: across currencies (RFC 0012 step 5)", (database) => {
  const inCurrency = (currency: string, d: ParsedDoc) => {
    const a = d as unknown as { txns: object[] };
    return { ...a, currency, txns: a.txns.map((t) => ({ ...t, currency })) } as unknown as ParsedDoc;
  };
  const held = async (w: ReturnType<typeof world>, owner: string) =>
    (await w.sql`select t.currency, a.currency as account, t.held, t.file_id is null as phone, t.amount::int as amount from transactions t join accounts a on a.id = t.account_id where t.household_id = ${hid(w.sql, owner)} order by t.booking_date, t.amount, t.currency`).map((r) => ({ ...r }));

  test("a payment goes to the card's account in its currency and is matched there, counted once", async () => {
    const w = world(database());
    const o = "x-sib";
    await w.setup(o);
    await w.upload(o, inCurrency("EUR", statement([], -30, -10)), "eur-old.pdf");
    await w.pay(o, "10.00", "Cafe Paris", 0, "12:00:00", "Muster Card", "EUR");
    expect(await held(w, o)).toEqual([{ currency: "EUR", account: "EUR", held: null, phone: true, amount: -1000 }]);
    await w.upload(o, statement([[1, -1000, "KAUF CHF", 0]]), "chf.pdf");
    // The franc line of the same amount is another payment.
    expect((await held(w, o)).length).toBe(2);
    await w.upload(o, inCurrency("EUR", statement([[1, -1000, "KAUF PARIS", 0]])), "eur.pdf");
    expect(await held(w, o)).toEqual([
      { currency: "CHF", account: "CHF", held: null, phone: false, amount: -1000 },
      { currency: "EUR", account: "EUR", held: null, phone: false, amount: -1000 },
    ]);
  });

  test("a payment held as foreign moves over once the account exists", async () => {
    const w = world(database());
    const o = "x-late";
    await w.setup(o);
    await w.pay(o, "10.00", "Cafe Paris", 0, "12:00:00", "Muster Card", "EUR");
    expect(await held(w, o)).toEqual([{ currency: "EUR", account: "CHF", held: "foreign", phone: true, amount: -1000 }]);
    await w.upload(o, inCurrency("EUR", statement([], -30, -10)), "eur.pdf");
    expect(await held(w, o)).toEqual([{ currency: "EUR", account: "EUR", held: null, phone: true, amount: -1000 }]);
  });

  test("a franc payment with a card on a euro account only is not counted", async () => {
    const w = world(database());
    const o = "x-eur-only";
    const { householdId } = await asOwner(w.sql, o);
    await w.sql`insert into accounts (household_id, kind, number, currency) values (${householdId}, 'account', ${IBAN}, 'EUR')`;
    await w.assign(o);
    await w.pay(o, "10.00", "Kiosk");
    expect(await held(w, o)).toEqual([{ currency: "CHF", account: "EUR", held: "foreign", phone: true, amount: -1000 }]);
    expect((await w.call(o, "POST", `/sources/${await w.eventOf(o, "Kiosk")}/keep`)).status).toBe(409);
  });

  test("a euro payment the bank booked in francs can still be merged into that line", async () => {
    const w = world(database());
    const o = "x-merge";
    await w.setup(o);
    await w.upload(o, inCurrency("EUR", statement([], -30, -10)), "eur.pdf");
    await w.pay(o, "10.00", "Cafe Paris", 0, "12:00:00", "Muster Card", "EUR");
    await w.upload(o, statement([[1, -970, "KAUF PARIS", 0]]), "chf.pdf");
    const own = await w.idOf(o, "Cafe Paris");
    const { merge } = await w.ok(o, "GET", `/transactions/${own}`);
    expect(merge.map((l: any) => [l.text, l.currency])).toEqual([["KAUF PARIS", "CHF"]]);
    await w.ok(o, "POST", `/sources/${await w.eventOf(o, "Cafe Paris")}/merge`, { transactionId: merge[0].id });
    expect(await held(w, o)).toEqual([{ currency: "CHF", account: "CHF", held: null, phone: false, amount: -970 }]);
    // The choice holds when everything is matched again.
    const { householdId } = await asOwner(w.sql, o);
    await workerRun(appOf(w.sql), householdId)((tx) => db(tx).transaction((d) => settle(d, householdId)));
    expect((await held(w, o)).length).toBe(1);
  });

  test("a receipt goes back to review when its payment is merged into a line of another currency", async () => {
    const w = world(database());
    const o = "x-receipt";
    await w.setup(o);
    await w.upload(o, inCurrency("EUR", statement([], -30, -10)), "eur.pdf");
    const { householdId, userId } = await asOwner(w.sql, o);
    // Private accounts, so that privacy is not what sends the receipt back.
    await w.sql`update accounts set private_to = ${userId} where household_id = ${householdId}`;
    await w.pay(o, "10.00", "Cafe Paris", 0, "12:00:00", "Muster Card", "EUR");
    const own = await w.idOf(o, "Cafe Paris");
    const photo = await w.file(o, "beleg.jpg");
    await w.sql`insert into receipts (household_id, private_to, file_id, transaction_id, account_id, status, total, currency, merchant, provider, model, prompt_version, items)
      select ${householdId}, ${userId}, ${photo}, t.id, t.account_id, 'applied', 1000, 'EUR', 'Cafe Paris', 'p', 'm', 'v', '[{"name":"Cafe","amount":1000,"categoryId":null}]'::jsonb from transactions t where t.id = ${own}`;
    const konto = await w.file(o, "chf.pdf");
    await w.sql`update files set uploaded_by = ${userId} where id = ${konto}`;
    await w.parse(konto, statement([[1, -970, "KAUF PARIS", 0]]));
    await w.ok(o, "POST", `/sources/${await w.eventOf(o, "Cafe Paris")}/merge`, { transactionId: await w.idOf(o, "KAUF PARIS") });
    expect({ ...(await w.sql`select status, transaction_id from receipts where file_id = ${photo}`)[0] }).toEqual({ status: "review", transaction_id: null });
  });

  test("a payment confirmation links only to a booking in its currency", async () => {
    const w = world(database());
    const o = "x-conf";
    await w.setup(o);
    const confirmation = { kind: "evidence", doc: "payment_confirmation", date: at(1), fields: { payments: 1, total: 8000, currency: "EUR", recipient: "Pizzeria Roma" }, boxes: [], checks: [], reconciled: true, txns: [], holdings: [], trades: [] } as unknown as ParsedDoc;
    const linked = async () => (await w.sql`select s.currency, t.currency as booking from booking_sources s join transactions t on t.id = s.transaction_id where s.kind = 'confirmation' and s.household_id = ${hid(w.sql, o)}`).map((r) => ({ ...r }));
    await w.upload(o, confirmation, "cre.pdf");
    await w.upload(o, statement([[1, -8000, "Zahlung CHF"]]), "chf.pdf");
    expect(await linked()).toEqual([]);
    await w.upload(o, inCurrency("EUR", statement([[1, -8000, "Zahlung EUR"]])), "eur.pdf");
    expect(await linked()).toEqual([{ currency: "EUR", booking: "EUR" }]);
  });

  // A EUR card payment the bank booked in francs counts once, from the franc line: the euro section
  // says nothing left that account on those days.
  const withUnused = () => ({ ...statement([[1, -970, "KAUF PARIS", 0]]), others: [{ ...statement([]), currency: "EUR", opening: 0, closing: 0, coverageOnly: true }] }) as unknown as ParsedDoc;

  test.each([["before", "y-before"], ["after", "y-after"]])("an unused currency section covers its account, read %s the account exists", async (order, o) => {
    const w = world(database());
    await w.setup(o);
    const account = () => w.upload(o, inCurrency("EUR", statement([], -30, -10)), "eur.pdf");
    if (order === "after") await account();
    await w.upload(o, withUnused(), "year.pdf");
    if (order === "before") await account();
    await w.pay(o, "10.00", "Cafe Paris", 0, "12:00:00", "Muster Card", "EUR");
    expect(await held(w, o)).toEqual([
      { currency: "EUR", account: "EUR", held: "uncovered", phone: true, amount: -1000 },
      { currency: "CHF", account: "CHF", held: null, phone: false, amount: -970 },
    ]);
  });
});

// Issue #189: PostFinance, Wallet and TWINT notifications. One payment is reported up to three times.
integration("events: notifications", (database) => {
  const clock = (min: number) => `${String(12 + Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`;
  function phone(owner: string) {
    const w = world(database());
    /** A notification `n` days after the base day, `min` minutes after noon. */
    const note = async (source: string, title: string, body: string, n = 0, min = 0, subtitle = "") =>
      w.send(await w.tokenOf(owner), { source, title, subtitle, body, occurredAt: `${at(n)}T${clock(min)}+01:00` });
    return {
      w,
      note,
      card: (amount: string, merchant: string, n = 0, min = 0) => note("PostFinance", "PostFinance Card Debit", `CHF ${amount} have been charged to card 1234. ${merchant}.`, n, min),
      wallet: (amount: string, merchant: string, n = 0, min = 0) => note("Wallet", "PostFinance AG", `CHF ${amount}`, n, min, merchant),
      debit: (amount: string, n = 1, min = 0) => note("PostFinance", "Debit booked", `A debit of CHF ${amount} has been booked to the account Current. Current balance: CHF 1’234.55.`, n, min),
      credit: (amount: string, n = 0, min = 0) => note("PostFinance", "Credit received", `A credit of CHF ${amount} has been booked to the account Current. Current balance: CHF 1’244.55.`, n, min),
      twint: (amount: string, shop: string, n = 0, min = 0) => note("TWINT", "✅ Payment successful", `The payment of CHF ${amount} to ${shop} was successful`, n, min),
      named: (name: string, n = 0, min = 0) => note("TWINT", "", `${name} has sent money.`, n, min),
      setup: async () => {
        await w.setup(owner);
        const [a] = await w.sql`select id from accounts where household_id = ${(await asOwner(w.sql, owner)).householdId} and number = ${IBAN}`;
        for (const [source, card] of [["notification", "Card 1234"], ["notification", "Account Current"], ["notification", "TWINT"], ["wallet", "PostFinance AG"]]) await w.ok(owner, "PUT", "/events/cards", { source, card, accountId: a!.id });
      },
      kinds: async () => (await w.sql`select coalesce(notice, kind) as k from booking_sources where household_id = ${hid(w.sql, owner)} and transaction_id is not null order by 1`).map((r) => r.k as string),
    };
  }
  const permutations = <T,>(xs: T[]): T[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

  test("card debit, Wallet, debit booked and statement line are one payment, in any order", async () => {
    let i = 0;
    for (const order of permutations(["card", "wallet", "debit", "statement"])) {
      const owner = `n-perm${i++}`;
      const p = phone(owner);
      await p.setup();
      const step: Record<string, () => Promise<unknown>> = {
        card: () => p.card("12.30", "Pizzeria Roma 3000 Bern"),
        wallet: () => p.wallet("12.30", "Pizzeria Roma' Bern, BE"),
        debit: () => p.debit("12.30"),
        statement: () => p.w.upload(owner, statement([[1, -1230, "KAUF Pizzeria", 0]])),
      };
      for (const s of order) await step[s]!();
      expect({ order, rows: (await p.w.rows(owner)).length, spent: await p.w.spent(owner), kinds: await p.kinds() }).toEqual({ order, rows: 1, spent: 1230, kinds: ["card", "debit", "statement", "wallet"] });
      expect((await p.w.rows(owner))[0]!.phone).toBe(false);
    }
  }, 120_000);

  test("before the statement: one unconfirmed booking named by the Wallet, not the debit notice", async () => {
    let i = 0;
    for (const order of permutations(["card", "wallet", "debit"])) {
      const owner = `n-open${i++}`;
      const p = phone(owner);
      await p.setup();
      const step: Record<string, () => Promise<unknown>> = { card: () => p.card("12.30", "Pizzeria Roma 3000 Bern"), wallet: () => p.wallet("12.30", "Roma' Bern, BE"), debit: () => p.debit("12.30") };
      for (const s of order) await step[s]!();
      expect({ order, brief: await p.w.brief(owner) }).toEqual({ order, brief: ["phone -1230 Roma' Bern, BE"] });
      expect((await p.w.rows(owner))[0]!.date).toBe(at(0));
      expect(await p.w.spent(owner)).toBe(1230);
    }
  }, 60_000);

  test("two equal payments on a day stay two, in any order", async () => {
    let i = 0;
    for (const order of [["c1", "w1", "c2", "w2", "d1", "d2"], ["d1", "d2", "w2", "w1", "c2", "c1"], ["d2", "c2", "d1", "w1", "c1", "w2"], ["c1", "c2", "d1", "d2", "w1", "w2"]]) {
      const owner = `n-two${i++}`;
      const p = phone(owner);
      await p.setup();
      const step: Record<string, () => Promise<unknown>> = {
        c1: () => p.card("5.00", "Kaffee", 0, 0),
        w1: () => p.wallet("5.00", "Kaffee", 0, 1),
        c2: () => p.card("5.00", "Kaffee", 0, 60),
        w2: () => p.wallet("5.00", "Kaffee", 0, 61),
        d1: () => p.debit("5.00", 1, 0),
        d2: () => p.debit("5.00", 1, 1),
      };
      for (const s of order) await step[s]!();
      expect({ order, rows: (await p.w.rows(owner)).length, spent: await p.w.spent(owner) }).toEqual({ order, rows: 2, spent: 1000 });
      await p.w.upload(owner, statement([[1, -500, "KAUF Kaffee", 0], [1, -500, "KAUF Kaffee", 0]]));
      expect({ order, rows: (await p.w.rows(owner)).map((r) => r.phone), spent: await p.w.spent(owner) }).toEqual({ order, rows: [false, false], spent: 1000 });
      expect(await p.kinds()).toEqual(["card", "card", "debit", "debit", "statement", "statement", "wallet", "wallet"]);
    }
  }, 60_000);

  test("a debit or credit booked without a counterpart is one unconfirmed booking without a merchant", async () => {
    const p = phone("n-lone");
    await p.setup();
    await p.debit("40.00", 1);
    await p.debit("40.00", 1);
    await p.credit("10.00", 1);
    expect(await p.w.brief("n-lone")).toEqual(["phone -4000 Debit", "phone 1000 Credit"]);
    await p.w.upload("n-lone", statement([[1, -4000, "LSV Muster"], [1, 1000, "GUTSCHRIFT"]]));
    expect((await p.w.rows("n-lone")).map((r) => r.phone)).toEqual([false, false]);
  });

  test("a debit long after a purchase of the same amount is another payment", async () => {
    const p = phone("n-late");
    await p.setup();
    await p.card("9.00", "Kiosk", 0);
    await p.debit("9.00", 6);
    expect((await p.w.rows("n-late")).length).toBe(2);
  });

  test("a TWINT payment and its debit booked are one; a card debit is not joined to it", async () => {
    const p = phone("n-twint");
    await p.setup();
    await p.debit("12.30", 0, 3);
    await p.twint("12.30", "Shop Name Town", 0, 0);
    expect(await p.w.brief("n-twint")).toEqual(["phone -1230 Shop Name Town"]);
    await p.card("12.30", "Kiosk", 0, 1);
    expect((await p.w.rows("n-twint")).length).toBe(2);
    expect(await p.w.spent("n-twint")).toBe(2460);
  });

  test("a TWINT name notice only names the matching credit, in either order", async () => {
    let i = 0;
    for (const first of ["name", "credit"]) {
      const owner = `n-name${i++}`;
      const p = phone(owner);
      await p.setup();
      if (first === "name") await p.named("Anna", 0, 0);
      expect((await p.w.rows(owner)).length).toBe(0);
      await p.credit("10.00", 0, 2);
      if (first === "credit") await p.named("Anna", 0, 0);
      expect(await p.w.brief(owner)).toEqual(["phone 1000 Anna"]);
      expect((await p.w.ok(owner, "GET", "/events/cards")).cards.every((c: any) => !c.waiting)).toBe(true);
    }
    // Two names and one credit: not guessed.
    const p = phone("n-names");
    await p.setup();
    await p.named("Anna", 0, 0);
    await p.named("Beat", 0, 1);
    await p.credit("10.00", 0, 2);
    expect(await p.w.brief("n-names")).toEqual(["phone 1000 Credit"]);
  });

  test("what records nothing is answered and not stored; unknown text is only counted", async () => {
    const p = phone("n-none");
    await p.setup();
    const r = await p.note("PostFinance", "eBill: new invoice", "A new invoice from Example AG, amount: CHF 10.00, for which you entered a standing approval will be paid by the due date.");
    expect(r.status).toBe(200);
    expect((await p.note("PostFinance", "Login", "Code 123456")).status).toBe(400);
    expect((await p.w.sources("n-none")).length).toBe(0);
    expect((await p.w.ok("n-none", "GET", "/events/cards")).discarded).toEqual({ postfinance: 1 });
  });

  test("deleting an unconfirmed payment removes everything the phone said of it, also what arrives later", async () => {
    const o = "n-del";
    const p = phone(o);
    await p.setup();
    await p.card("12.30", "Kiosk");
    await p.wallet("12.30", "Kiosk");
    const [s] = await p.w.sql`select id from booking_sources where household_id = ${hid(p.w.sql, o)} and notice = 'card'`;
    await p.w.ok(o, "DELETE", `/sources/${s!.id}`);
    expect((await p.w.rows(o)).length).toBe(0);
    // A debit that comes later is not known to be that payment: shown rather than lost.
    await p.debit("12.30");
    expect(await p.w.brief(o)).toEqual(["phone -1230 Debit"]);
  });

  test("a dismissed payment does not take a later debit from the payment it belongs to", async () => {
    const o = "n-del2";
    const p = phone(o);
    await p.setup();
    await p.card("12.30", "Falsch", 0, 0);
    const [s] = await p.w.sql`select id from booking_sources where household_id = ${hid(p.w.sql, o)} and notice = 'card'`;
    await p.w.ok(o, "DELETE", `/sources/${s!.id}`);
    await p.card("12.30", "Echt", 1, 0);
    await p.debit("12.30", 2);
    expect(await p.w.brief(o)).toEqual(["phone -1230 Echt"]);
  });

  test("a debit does not join a payment a statement already books before its window", async () => {
    let i = 0;
    for (const order of permutations(["pay", "statement", "debit"])) {
      for (const by of ["card", "transaction"]) {
        const owner = `n-booked${i++}`;
        const p = phone(owner);
        await p.setup();
        const step: Record<string, () => Promise<unknown>> = {
          // "transaction": the Wallet automation from before notifications were read.
          pay: () => (by === "card" ? p.card("8.00", "Kiosk") : p.w.pay(owner, "8.00", "Kiosk")),
          statement: () => p.w.upload(owner, statement([[0, -800, "KAUF Kiosk", 0]], -9, 1)),
          debit: () => p.debit("8.00", 4),
        };
        for (const s of order) await step[s]!();
        expect({ order, by, brief: (await p.w.brief(owner)).map((b) => b.replace(/ (KAUF )?Kiosk$/, " Kiosk")), spent: await p.w.spent(owner) }).toEqual({ order, by, brief: ["file -800 Kiosk", "phone -800 Debit"], spent: 1600 });
      }
    }
  }, 120_000);

  /** Two members of one household, each with a phone that hears of the shared account. */
  async function couple(name: string) {
    const [a, b] = [phone(`${name}-ann`), phone(`${name}-ben`)];
    await a.setup();
    const ann = await asOwner(a.w.sql, `${name}-ann`);
    const ben = await asOwner(a.w.sql, `${name}-ben`);
    await a.w.sql`delete from memberships where user_id = ${ben.userId}`;
    await a.w.sql`insert into memberships (household_id, user_id, role) values (${ann.householdId}, ${ben.userId}, 'member')`;
    await b.setup();
    const out = async (who: "ann" | "ben") => Number((await a.w.ok(`${name}-${who}`, "GET", "/bookings")).out);
    return { a, b, out, owner: `${name}-ann` };
  }

  test("both members' copies of a notice take one statement line and count once for each", async () => {
    let i = 0;
    for (const order of permutations(["ann", "ben", "statement"])) {
      const c = await couple(`j-debit${i++}`);
      const step: Record<string, () => Promise<unknown>> = {
        ann: () => c.a.debit("30.00", 1, 0),
        ben: () => c.b.debit("30.00", 1, 1),
        statement: () => c.a.w.upload(c.owner, statement([[1, -3000, "LSV Muster"]])),
      };
      for (const s of order) await step[s]!();
      expect({ order, ann: await c.out("ann"), ben: await c.out("ben"), rows: (await c.a.w.rows(c.owner)).length }).toEqual({ order, ann: 3000, ben: 3000, rows: 1 });
    }
  }, 120_000);

  test("the card holder's payment takes the other member's copy of its debit along", async () => {
    let i = 0;
    for (const order of permutations(["card", "ann", "ben", "statement"])) {
      const c = await couple(`j-card${i++}`);
      const step: Record<string, () => Promise<unknown>> = {
        card: () => c.b.card("30.00", "Bens Kauf"),
        ann: () => c.a.debit("30.00", 1, 0),
        ben: () => c.b.debit("30.00", 1, 1),
        statement: () => c.a.w.upload(c.owner, statement([[1, -3000, "KAUF Roma", 0]])),
      };
      for (const s of order) await step[s]!();
      expect({ order, ann: await c.out("ann"), ben: await c.out("ben"), rows: (await c.a.w.rows(c.owner)).length }).toEqual({ order, ann: 3000, ben: 3000, rows: 1 });
      expect(JSON.stringify(await c.a.w.ok(c.owner, "GET", "/bookings"))).not.toContain("Bens Kauf");
    }
  }, 120_000);

  test("two equal payments of a shared account stay two with two phones", async () => {
    const c = await couple("j-two");
    for (const min of [0, 1]) {
      await c.a.debit("5.00", 1, min);
      await c.b.debit("5.00", 1, min);
    }
    expect([await c.out("ann"), await c.out("ben")]).toEqual([1000, 1000]);
    await c.a.w.upload(c.owner, statement([[1, -500, "LSV A"], [1, -500, "LSV A"]]));
    expect([await c.out("ann"), await c.out("ben")]).toEqual([1000, 1000]);
    expect((await c.a.w.rows(c.owner)).length).toBe(2);
  });

  test("the debit that pays one's own card is a transfer, not spending, in either order", async () => {
    let i = 0;
    const topUp = (p: ReturnType<typeof phone>) => p.note("PostFinance", "Credit card credit", 'Due to a payment of CHF 100.00 received, the amount available on the "1234" card is currently CHF 1’000.00.', 1, 5);
    for (const order of [["debit", "credit"], ["credit", "debit"]]) {
      const owner = `n-own${i++}`;
      const p = phone(owner);
      await p.setup();
      const step: Record<string, () => Promise<unknown>> = { debit: () => p.debit("100.00", 1, 0), credit: () => topUp(p) };
      for (const s of order) await step[s]!();
      expect(await p.w.brief(owner)).toEqual(["phone -10000 Payment to own card"]);
      await categoriseHousehold(p.w.sql, (await asOwner(p.w.sql, owner)).householdId);
      expect((await p.w.rows(owner))[0]!.cat).toBe("transfer.card");
      expect((await p.w.ok(owner, "GET", "/events/cards")).cards.every((c: any) => !c.waiting)).toBe(true);
    }
    // Two debits it could be: neither is taken.
    const p = phone("n-own-two");
    await p.setup();
    await p.debit("100.00", 1, 0);
    await p.debit("100.00", 1, 1);
    await topUp(p);
    expect(await p.w.brief("n-own-two")).toEqual(["phone -10000 Debit", "phone -10000 Debit"]);
  });

  test("split and merge move everything the phone said; a deleted statement leaves one booking", async () => {
    const o = "n-split";
    const p = phone(o);
    await p.setup();
    await p.card("12.30", "Kiosk");
    await p.debit("12.30");
    const file = await p.w.upload(o, statement([[1, -1230, "KAUF", 0]]));
    const [s] = await p.w.sql`select id from booking_sources where household_id = ${hid(p.w.sql, o)} and notice = 'card'`;
    await p.w.ok(o, "POST", `/sources/${s!.id}/split`);
    expect((await p.w.rows(o)).map((r) => `${r.phone}`).sort()).toEqual(["false", "true"]);
    const line = (await p.w.rows(o)).find((r) => !r.phone)!.id;
    await p.w.ok(o, "POST", `/sources/${s!.id}/merge`, { transactionId: line });
    expect((await p.w.rows(o)).length).toBe(1);
    expect(await p.kinds()).toEqual(["card", "debit", "statement"]);
    await p.w.ok(o, "DELETE", `/files/${file}`);
    expect(await p.w.brief(o)).toEqual(["phone -1230 Kiosk"]);
    expect(await p.kinds()).toEqual(["card", "debit"]);
  });
});
