import type { Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, asOwner, hid, integration, ownerMiddleware } from "./int-support";

// The Transactions table and the balance line on a real database. Synthetic data only.

async function api(sql: Sql) {
  const { bookingRoutes } = await import("./routes/bookings");
  const { money } = await import("./routes/money");
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(sql));
  app.route("/v1", bookingRoutes());
  app.route("/v1", money());
  return async (owner: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method: body === undefined ? "GET" : "POST", headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, json: res.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as any) : undefined };
  };
}

async function world(sql: Sql, owner: string) {
  await asOwner(sql, owner);
  const file = await addFile(sql, owner, "konto.pdf", "rep", "application/pdf", `bookings-${owner}`);
  const [acct] = await sql`insert into accounts (household_id, kind, number) values (${hid(sql, owner)}, 'account', ${"CH00" + owner}) returning id`;
  const a = acct!.id as string;
  let n = 0;
  const add = (date: string, amount: number, category: string | null, text: string) =>
    sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, category_id, dedupe_key)
        values (${hid(sql, owner)}, ${a}, ${file}, ${date}, ${amount}, ${text}, ${category}, ${`k${n++}`}) returning id`;
  await add("2025-03-03", -6420, "food.groceries", "Migros Muster");
  await add("2025-03-03", -1500, "food.restaurants", "Pizzeria Roma");
  await add("2025-03-10", -20000, null, "=HYPERLINK(1) 100% Kiosk");
  await add("2025-03-25", 500000, "income.salary", "Lohn MUSTER AG");
  await add("2025-02-10", -999, "food.groceries", "Migros Muster");
  await sql`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled)
            values (${hid(sql, owner)}, ${a}, ${file}, '2025-03-01', '2025-03-31', 100000, 572080, true)`;
}

integration("bookings routes", (db) => {
  test("search, filters, sort, paging, export, bulk category, months, balance", async () => {
    const { sql } = db();
    const call = await api(sql);
    await world(sql, "book-a");
    const get = async (path: string) => (await call("book-a", path)).json;

    const march = await get("/bookings?month=2025-03");
    expect([march.total, march.in, march.out, march.page, march.size]).toEqual([4, "500000", "27920", 1, 25]);
    expect(march.days["2025-03-03"]).toBe("-7920");
    expect((await get("/bookings")).total).toBe(5);

    const names = async (qs: string) => (await get(`/bookings?month=2025-03&${qs}`)).rows.map((r: any) => r.text);
    expect(await names("q=migros+groceries+64.20+march+monday")).toEqual(["Migros Muster"]);
    expect(await names("q=%3E100+%3C300")).toEqual(["=HYPERLINK(1) 100% Kiosk"]);
    expect(await names("q=100%25")).toEqual(["=HYPERLINK(1) 100% Kiosk"]);
    expect(await names("q=_")).toEqual([]);
    expect(await names("category=food&sort=amount:asc")).toEqual(["Migros Muster", "Pizzeria Roma"]);
    expect(await names("category=other.uncategorised")).toEqual(["=HYPERLINK(1) 100% Kiosk"]);
    expect(await names("dir=in&min=100&max=999999")).toEqual(["Lohn MUSTER AG"]);
    expect((await get("/bookings?page=9")).page).toBe(1);

    const { ids } = await get("/bookings/ids?month=2025-03&category=food");
    expect(ids.length).toBe(2);
    const exported = await call("book-a", "/bookings/export?month=2025-03&sort=amount:asc");
    expect(exported.text).toContain(`"'=HYPERLINK(1) 100% Kiosk"`);
    expect(exported.text).toContain(`,"-200.00"`);
    expect((await call("book-a", "/bookings/export", { ids })).text.trim().split("\r\n").length).toBe(3);
    expect((await call("book-a", "/bookings/export", { ids: ["x"] })).status).toBe(400);

    expect((await get("/bookings/months")).months).toEqual([
      { month: "2025-02", n: 1, uncategorised: 0 },
      { month: "2025-03", n: 4, uncategorised: 1 },
    ]);
    const balance = await get("/bookings/balance?month=2025-03");
    expect([balance.accounts, balance.days.length, balance.days[0].balance, balance.days[2].balance, balance.days.at(-1).balance]).toEqual([1, 31, "100000", "92080", "572080"]);
    expect(await get("/bookings/balance?month=2025-02")).toEqual({ days: [], accounts: 0, left: 1, each: [], unrated: [], unconverted: [] });

    // Another household sees and changes nothing.
    await asOwner(sql, "book-b");
    expect((await call("book-b", "/bookings")).json.total).toBe(0);
    expect((await call("book-b", "/bookings/category", { ids, category: "food.bakery" })).json.changed).toBe(0);
    expect((await call("book-a", "/bookings/category", { ids, category: "food.bakery" })).json.changed).toBe(2);
    expect((await get("/bookings?category=food.bakery")).total).toBe(2);
  });

  test("a boundary day is counted once, split bookings once, texts cannot start a formula, accounts sort as shown", async () => {
    const { sql } = db();
    const call = await api(sql);
    const owner = "book-c";
    const get = async (path: string) => (await call(owner, path)).json;
    await asOwner(sql, owner);
    const account = async (kind: string, number: string, name: string | null) =>
      (await sql`insert into accounts (household_id, kind, number, name) values (${hid(sql, owner)}, ${kind}, ${number}, ${name}) returning id`)[0]!.id as string;
    const a = await account("account", "CH0000000001", null);
    const card = await account("card", "4111000000000002", "Zebra");
    const file = (n: string) => addFile(sql, owner, `${n}.xml`, "camt053", "application/xml", `boundary-${n}`);
    const [first, second] = [await file("first"), await file("second")];
    let n = 0;
    const add = async (acct: string, fileId: string, date: string, amount: number, category: string, text: string) =>
      (await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, category_id, dedupe_key)
                 values (${hid(sql, owner)}, ${acct}, ${fileId}, ${date}, ${amount}, ${text}, ${category}, ${`c${n++}`}) returning id`)[0]!.id as string;
    const statement = (fileId: string, start: string, end: string, opening: number, closing: number) =>
      sql`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled)
          values (${hid(sql, owner)}, ${a}, ${fileId}, ${start}, ${end}, ${opening}, ${closing}, true)`;
    // camt.053: the second statement starts on the day the first one closed, and both book on it.
    await add(a, first, "2025-04-10", -1000, "food.groceries", "a;=1+1");
    await add(a, second, "2025-04-10", -200, "food.restaurants", "b");
    const split = await add(a, second, "2025-04-20", -3000, "food.groceries", "split");
    await add(a, second, "2025-04-21", -500, "transfer.own", "own");
    await add(card, second, "2025-04-22", -100, "shopping.general", "card");
    await statement(first, "2025-04-01", "2025-04-10", 10000, 9000);
    await statement(second, "2025-04-10", "2025-04-30", 9000, 5300);

    const { days } = await get("/bookings/balance?month=2025-04");
    const on = (d: string) => days.find((x: any) => x.day === d)?.balance;
    expect([on("2025-04-09"), on("2025-04-10"), on("2025-04-20"), on("2025-04-30")]).toEqual(["10000", "8800", "5800", "5300"]);

    const [receipt] = await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${hid(sql, owner)}, 'split', 'r.jpg', 'image/jpeg', 1, 'receipt') returning id`;
    await sql`insert into receipts (household_id, file_id, transaction_id, status, total, items, provider, model, prompt_version)
              values (${hid(sql, owner)}, ${receipt!.id}, ${split}, 'applied', 3000,
                      ${sql.json([{ name: "Brot", amount: 2000, categoryId: "food.bakery" }, { name: "Milch", amount: 1000, categoryId: "food.groceries" }])}, 'test', 'test', 'test')`;
    expect(await get("/booking-counts?month=2025-04")).toEqual({ all: 4, expense: 4, income: 0, groups: { food: 3, shopping: 1 } });

    const exported = await call(owner, "/bookings/export?month=2025-04");
    expect(exported.text).toContain(`"a;'=1+1"`);
    expect(exported.text.split("\r\n")[1]).toStartWith(`"2025-04-22",`);

    // Shown as "Bank account 0001" and "Zebra".
    expect((await get("/bookings?month=2025-04&sort=account:asc")).rows.at(-1).text).toBe("card");
    expect((await get("/bookings?month=2025-04&sort=account:desc")).rows[0].text).toBe("card");
  });
});
