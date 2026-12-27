import "./int-env";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { resolveIdentity, type Env } from "./identity";
import { appOf, integration } from "./int-support";
import { inRequest } from "./request";
import { money } from "./routes/money";

const ISS = "https://auth.example.org";

integration("savings goal and balances", (db) => {
  test("goal: set, read, clear, refuse; kept per household; balances of bank accounts only", async () => {
    const { sql } = db();
    const as = async (name: string) => {
      const me = await resolveIdentity(sql, { sub: `s-${name}`, username: name, groups: [] } as never, ISS);
      const app = new Hono<Env>();
      app.use("*", async (c, next) => (c.set("userId", me.userId), c.set("householdId", me.householdId), inRequest(appOf(sql), c, next)));
      app.route("/v1", money());
      const req = async (method: string, path: string, body?: unknown) => {
        const res = await app.request(`/v1${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, json: (await res.json()) as any };
      };
      return { me, req };
    };
    const a = await as("goal-a");
    const b = await as("goal-b");
    expect((await a.req("GET", "/savings-goal")).json).toEqual({ percent: null });
    expect((await a.req("PUT", "/savings-goal", { percent: 20 })).status).toBe(200);
    expect((await a.req("PUT", "/savings-goal", { percent: 25 })).status).toBe(200);
    expect((await a.req("GET", "/savings-goal")).json).toEqual({ percent: 25 });
    expect((await b.req("GET", "/savings-goal")).json).toEqual({ percent: null });
    for (const percent of [0, 101, 2.5, "25", undefined]) expect((await a.req("PUT", "/savings-goal", { percent })).status).toBe(400);
    expect((await a.req("PUT", "/savings-goal", { percent: null })).status).toBe(200);
    expect((await a.req("GET", "/savings-goal")).json).toEqual({ percent: null });

    const h = a.me.householdId;
    for (const [kind, number, closing] of [["account", "CH-A", 123450], ["card", "4111", -5000]] as const) {
      const [acct] = await sql`insert into accounts (household_id, kind, number) values (${h}, ${kind}, ${number}) returning id`;
      const [file] = await sql`insert into files (household_id, name, sha256, size, kind, mime) values (${h}, ${number}, ${number}, 1, ${kind}, 'application/pdf') returning id`;
      await sql`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled) values (${h}, ${acct!.id}, ${file!.id}, '2025-01-01', '2025-01-31', 0, ${closing}, true)`;
    }
    const { balances } = (await a.req("GET", "/balances")).json;
    expect(balances.map((r: any) => [r.period_end, r.closing])).toEqual([["2025-01-31", "123450"]]);
    expect((await b.req("GET", "/balances")).json).toEqual({ balances: [], accounts: [] });

    const [t] = await sql`select account_id, file_id from statements where household_id = ${h} limit 1`;
    await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, category_id, dedupe_key) values (${h}, ${t!.account_id}, ${t!.file_id}, '2025-01-05', -100, 'x', 'food.groceries', 'k1')`;
    expect((await a.req("GET", "/booking-counts?month=2025-01")).json).toEqual({ all: 1, expense: 1, income: 0, groups: { food: 1 } });
    expect((await b.req("GET", "/booking-counts?month=2025-01")).json.all).toBe(0);
    expect((await a.req("GET", "/booking-counts?month=2025")).status).toBe(400);
  });
});
