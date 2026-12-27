import "./int-env";
import { enqueueCategorise, householdOfJob } from "./categorise-job";
import { coverageOf } from "./statements";
import { counterparty, db as drizzle, merchantKey, type CsvMapping, type Extracted, type ParsedDoc, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { type Env } from "./identity";
import { integration, ingest, categoriseHousehold, authMiddleware, resolveIdentity, parseFile, sqlDeps, appOf } from "./int-support";
import { inRequest } from "./request";

import { csvRoutes } from "./routes/csv";
import { fileRoutes } from "./routes/files";
import { money } from "./routes/money";
import { hashToken, ingestRoute, tokenRoutes } from "./routes/tokens";
import { blobs } from "./store";

// RFC 0001 stage 2: household_id and private_to are the only scoping. Two households (A with the members
// anna and bea, B with ben) and a private account of anna's, against a real database, through every route
// and job. Synthetic data only.
const IBAN_PRIVATE = "CH9300762011623852957";
const IBAN_SHARED = "CH5604835012345678009";

interface World {
  A: string;
  B: string;
  anna: string;
  bea: string;
  ben: string;
  f: { shared: string; private: string; ben: string };
  acct: { shared: string; private: string; ben: string };
  t: Record<"s1" | "s2" | "s3" | "s4" | "s5" | "p1" | "p2" | "p3" | "p4" | "p5" | "p6" | "b1", string>;
  rule: { a: string; ben: string };
  goal: { a: string; ben: string };
  token: { anna: string; bea: string; ben: string };
}

const one = async (q: Promise<any[]>) => (await q)[0]!;

/**
 * Household A: a shared file with a shared account (S1 expense, S2 its payback, S3 uncategorised, S4 expense,
 * S5 unlinked income) and a private file with a private account (P1 expense, P2 payback, P3 uncategorised, P4 a
 * private payback of the shared S4, P5 uncategorised private booking inside the shared file, P6 unlinked private
 * income), a shared fee and a private one, trades and holdings of both, rules, budgets, goals, a CSV mapping.
 * Household B holds the same bytes, account number and dedupe keys as A's shared rows, plus one booking of its own.
 */
async function world(sql: Sql): Promise<World> {
  const user = async (name: string) => (await one(sql`insert into users (username) values (${name}) returning id`)).id as string;
  const household = async (name: string) => (await one(sql`insert into households (name, legacy_owner) values (${name}, ${name}) returning id`)).id as string;
  const [anna, bea, ben] = [await user("anna"), await user("bea"), await user("ben")];
  const [A, B] = [await household("hh-a"), await household("hh-b")];
  await sql`insert into memberships (household_id, user_id, role) values (${A}, ${anna}, 'admin'), (${A}, ${bea}, 'member'), (${B}, ${ben}, 'admin')`;

  const sharedSha = (await blobs().put(new TextEncoder().encode("%PDF-scoping shared bytes"))).sha256;
  const privateSha = (await blobs().put(new TextEncoder().encode("%PDF-scoping private bytes"))).sha256;
  const file = async (h: string, sha: string, name: string, kind: string, priv: string | null) =>
    (await one(sql`insert into files (household_id, private_to, sha256, name, mime, size, kind) values (${h}, ${priv}, ${sha}, ${name}, 'application/pdf', 5, ${kind}) returning id`)).id as string;
  const f = { shared: await file(A, sharedSha, "gemeinsam.pdf", "rep", null), private: await file(A, privateSha, "privat.pdf", "rep", anna), ben: await file(B, sharedSha, "gemeinsam.pdf", "rep", null) };
  const account = async (h: string, number: string, priv: string | null) =>
    (await one(sql`insert into accounts (household_id, private_to, kind, number) values (${h}, ${priv}, 'account', ${number}) returning id`)).id as string;
  const acct = { shared: await account(A, IBAN_SHARED, null), private: await account(A, IBAN_PRIVATE, anna), ben: await account(B, IBAN_SHARED, null) };
  for (const [h, a, fl, priv] of [[A, acct.shared, f.shared, null], [A, acct.private, f.private, anna], [B, acct.ben, f.ben, null]] as const)
    await sql`insert into statements (household_id, private_to, account_id, file_id, opening, closing, reconciled) values (${h}, ${priv}, ${a}, ${fl}, 0, 100, true)`;
  await sql`insert into parses (household_id, file_id, parser, parser_version, status) values (${A}, ${f.shared}, 'p', '1', 'ok'), (${A}, ${f.private}, 'p', '1', 'ok'), (${B}, ${f.ben}, 'p', '1', 'ok')`;

  const txn = async (h: string, priv: string | null, a: string, fl: string, date: string, amount: number, text: string, cat: string | null, key: string) =>
    (await one(sql`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, counterparty, merchant, category_id, dedupe_key)
                   values (${h}, ${priv}, ${a}, ${fl}, ${date}, ${amount}, ${text}, ${text}, ${text.toLowerCase()}, ${cat}, ${key}) returning id`)).id as string;
  const t = {
    s1: await txn(A, null, acct.shared, f.shared, "2025-03-05", -5000, "Pizzeria Roma", "food.restaurants", "k-s1"),
    s2: await txn(A, null, acct.shared, f.shared, "2025-03-10", 1000, "Rueckzahlung Anna", "income.received", "k-s2"),
    s3: await txn(A, null, acct.shared, f.shared, "2025-03-11", -300, "Kiosk", null, "k-s3"),
    s4: await txn(A, null, acct.shared, f.shared, "2025-03-07", -9000, "Velo Shop", "food.groceries", "k-s4"),
    s5: await txn(A, null, acct.shared, f.shared, "2025-03-12", 400, "Gutschrift Muster AG", "income.received", "k-s5"),
    p1: await txn(A, anna, acct.private, f.private, "2025-03-06", -7000, "Geheim AG", "food.groceries", "k-p1"),
    p2: await txn(A, anna, acct.private, f.private, "2025-03-12", 2000, "Geheim Rueckzahlung", "income.received", "k-p2"),
    p3: await txn(A, anna, acct.private, f.private, "2025-03-13", -400, "Privat Kiosk", null, "k-p3"),
    p4: await txn(A, anna, acct.private, f.private, "2025-03-08", 3000, "Geheim Velo Gutschrift", "income.received", "k-p4"),
    p5: await txn(A, anna, acct.private, f.shared, "2025-03-14", -50, "Privat im gemeinsamen File", null, "k-p5"),
    p6: await txn(A, anna, acct.private, f.private, "2025-03-15", 500, "Geheim Gutschrift", "income.received", "k-p6"),
    // Household B: the same dedupe key and account number as S1, its own booking.
    b1: await txn(B, null, acct.ben, f.ben, "2025-03-05", -111, "Ben Kiosk", "food.restaurants", "k-s1"),
  };
  await sql`insert into reimbursements (household_id, expense_id, income_id) values (${A}, ${t.s1}, ${t.s2}), (${A}, ${t.p1}, ${t.p2}), (${A}, ${t.s4}, ${t.p4})`;

  await sql`insert into trades (household_id, private_to, file_id, kind, trade_date, isin, gross, total, dedupe_key) values
    (${A}, null, ${f.shared}, 'buy', '2025-03-14', 'CH0000000001', 1, 1, 't1'), (${A}, ${anna}, ${f.private}, 'buy', '2025-03-15', 'CH0000000002', 2, 2, 't2'), (${B}, null, ${f.ben}, 'buy', '2025-03-14', 'CH0000000001', 1, 1, 't1')`;
  await sql`insert into holdings (household_id, private_to, file_id, as_of, isin, name, currency, units, price, value) values
    (${A}, null, ${f.shared}, '2025-03-31', 'CH0000000001', 'Muster Fonds', 'CHF', 1, 1, 1), (${A}, ${anna}, ${f.private}, '2025-03-31', 'CH0000000002', 'Geheim Fonds', 'CHF', 1, 1, 2), (${B}, null, ${f.ben}, '2025-03-31', 'CH0000000001', 'Muster Fonds', 'CHF', 1, 1, 1)`;
  await sql`insert into fees (household_id, private_to, file_id, kind, fee_date, amount, dedupe_key) values
    (${A}, null, ${f.shared}, 'commission', '2025-03-14', 150, 'f1'), (${A}, ${anna}, ${f.private}, 'custody', '2025-03-31', 2000, 'f2'), (${B}, null, ${f.ben}, 'commission', '2025-03-14', 150, 'f1')`;
  const rule = async (h: string, pattern: string) => (await one(sql`insert into rules (household_id, field, pattern, category_id) values (${h}, 'merchant', ${pattern}, 'food.restaurants') returning id`)).id as string;
  const goal = async (h: string, name: string) => (await one(sql`insert into goals (household_id, name, target) values (${h}, ${name}, 1000) returning id`)).id as string;
  await sql`insert into budgets (household_id, category_id, monthly_limit) values (${A}, 'food.groceries', 40000), (${B}, 'food.groceries', 100)`;
  await sql`insert into settings (household_id, key, value) values
    (${A}, 'csv_mappings', ${sql.json([{ name: "Konto A" }] as never)}), (${B}, 'csv_mappings', ${sql.json([{ name: "Konto B" }] as never)}), (${A}, 'classifier_eval', ${sql.json({ holdout: 3 } as never)})`;
  const token = async (h: string, u: string, name: string) => (await one(sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${h}, ${u}, ${name}, ${"hash-" + name}) returning id`)).id as string;
  return {
    A, B, anna, bea, ben, f, acct, t,
    rule: { a: await rule(A, "pizzeria roma"), ben: await rule(B, "ben kiosk") },
    goal: { a: await goal(A, "Ferien"), ben: await goal(B, "Velo") },
    token: { anna: await token(A, anna, "annas"), bea: await token(A, bea, "beas"), ben: await token(B, ben, "bens") },
  };
}

/** Every route, as a person of a household. The context is injected where the auth middleware would set it. */
function client(sql: Sql, who: { userId: string; householdId: string }) {
  const app = new Hono<Env>();
  app.use("*", async (c, next) => (c.set("userId", who.userId), c.set("householdId", who.householdId), inRequest(appOf(sql), c, next)));
  app.route("/v1", fileRoutes());
  app.route("/v1", tokenRoutes());
  app.route("/v1", money());
  app.route("/v1", csvRoutes());
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const isJson = (res.headers.get("content-type") ?? "").includes("json");
    return { status: res.status, json: (isJson ? await res.json() : null) as any, res };
  };
}

/** Everything a household owns, as JSON: equal before and after means nothing of it changed. */
async function fingerprint(sql: Sql, household: string) {
  const out: unknown[] = [];
  for (const t of ["files", "accounts", "statements", "transactions", "trades", "holdings", "fees", "rules", "budgets", "goals", "reimbursements", "settings", "ingest_tokens", "parses"])
    out.push(await sql.unsafe(`select to_jsonb(x) as j from ${t} x where household_id = $1 order by to_jsonb(x)::text`, [household]));
  return JSON.stringify(out);
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

integration("household scoping", (db) => {
  // The first test builds the world once; the others read it, and the mutating ones run last (bun runs tests in order).
  let w: World;
  const setup = async () => (w ??= await world(db().sql));

  test("a second household sees none of the first household's rows on any read route", async () => {
    const { sql } = db();
    await setup();
    const ben = client(sql, { userId: w.ben, householdId: w.B });
    expect((await ben("GET", "/files")).json.files.map((x: any) => x.name)).toEqual(["gemeinsam.pdf"]);
    expect((await ben("GET", "/files")).json.files.map((x: any) => x.id)).toEqual([w.f.ben]);
    const txns = (await ben("GET", "/transactions")).json.transactions;
    expect(txns.map((x: any) => x.text)).toEqual(["Ben Kiosk"]);
    expect((await ben("GET", "/transactions?q=Geheim")).json.transactions).toEqual([]);
    expect((await ben("GET", "/rules")).json.rules.map((x: any) => x.id)).toEqual([w.rule.ben]);
    expect((await ben("GET", "/budgets")).json.budgets).toEqual([{ category_id: "food.groceries", monthly_limit: "100" }]);
    expect((await ben("GET", "/goals")).json.goals.map((x: any) => x.id)).toEqual([w.goal.ben]);
    expect((await ben("GET", "/csv-mappings")).json.mappings).toEqual([{ name: "Konto B" }]);
    expect((await ben("GET", "/tokens")).json.tokens.map((x: any) => x.id)).toEqual([w.token.ben]);
    expect((await ben("GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "150", n: 1 }]);
    expect((await ben("GET", "/review")).json).toMatchObject({ transactions: [], total: 0, evaluation: null });
    const spending = (await ben("GET", "/spending?from=2025-03&to=2025-03")).json;
    expect(spending.rows).toEqual([{ month: "2025-03", category: "food.restaurants", amount: "-111", n: 1 }]);
    expect(spending.merchants).toEqual([{ merchant: "ben kiosk", category: "food.restaurants", spent: "111", n: 1 }]);
    expect((await ben("GET", "/summary/monthly")).json.months).toEqual([{ month: "2025-03", income: null, spending: "111", saved: null }]);
    const insights = JSON.stringify((await ben("GET", "/insights?month=2025-03")).json);
    for (const secret of ["Pizzeria", "Geheim", "Velo Shop", "5000", "9000", "7000"]) expect(insights).not.toContain(secret);
  });

  test("a second household cannot read, update, delete or link the first household's rows", async () => {
    const { sql } = db();
    await setup();
    const before = await fingerprint(sql, w.A);
    const ben = client(sql, { userId: w.ben, householdId: w.B });
    for (const f of [w.f.shared, w.f.private]) {
      expect((await ben("GET", `/files/${f}`)).status).toBe(404);
      expect((await ben("GET", `/files/${f}/raw`)).status).toBe(404);
      expect((await ben("POST", `/files/${f}/reparse`)).status).toBe(404);
    }
    for (const id of [w.t.s1, w.t.p1]) {
      expect((await ben("GET", `/transactions/${id}`)).status).toBe(404);
      expect((await ben("POST", `/transactions/${id}/category`, { category: "food.groceries" })).status).toBe(404);
    }
    expect((await ben("POST", `/transactions/${w.t.s1}/reimbursements`, { incomeId: w.t.s5 })).status).toBe(400);
    expect((await ben("POST", `/transactions/${w.t.b1}/reimbursements`, { incomeId: w.t.s5 })).status).toBe(400);
    expect((await ben("DELETE", `/reimbursements/${w.t.s2}`)).status).toBe(200); // not an error, but it removes nothing
    expect((await ben("DELETE", `/rules/${w.rule.a}`)).status).toBe(200);
    expect((await ben("PATCH", `/goals/${w.goal.a}`, { saved: 999 })).status).toBe(200);
    expect((await ben("DELETE", `/goals/${w.goal.a}`)).status).toBe(200);
    expect((await ben("PUT", "/budgets/food.groceries", { limit: null })).status).toBe(200); // deletes ben's own limit only
    expect((await ben("DELETE", `/tokens/${w.token.anna}`)).status).toBe(404);
    expect((await ben("DELETE", `/csv-mappings/${encodeURIComponent("Konto A")}`)).status).toBe(200);
    expect((await ben("PUT", "/csv-mappings", { name: "x" })).status).toBe(400); // invalid mapping: refused, nothing stored
    expect(await fingerprint(sql, w.A)).toBe(before);
    // ben's own limit went away, A's stayed.
    expect((await sql`select count(*)::int as n from budgets where household_id = ${w.B}`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from budgets where household_id = ${w.A}`)[0]!.n).toBe(1);
    // The queue depth is the household's own: A's categorise job is not B's.
    await sql`insert into jobs (kind, payload, household_id) values ('categorise', ${sql.json({ householdId: w.A })}, ${w.A}), ('categorise', ${sql.json({ householdId: w.B })}, ${w.B}), ('categorise', ${sql.json({ householdId: w.B })}, ${w.B})`;
    expect((await ben("GET", "/status")).json.jobs).toEqual([{ requires: "cpu", status: "queued", n: 3 }]); // the two above and the one ben's DELETE /rules queued
    await sql`delete from jobs`;
  });

  test("the same sha256, account number and dedupe keys coexist across households and collide inside one", async () => {
    const { sql } = db();
    await setup();
    // The world already holds them twice (S1's key, the shared bytes and the shared number in A and B).
    expect((await sql`select count(*)::int as n from files where sha256 = (select sha256 from files where id = ${w.f.shared})`)[0]!.n).toBe(2);
    expect((await sql`select count(*)::int as n from accounts where number = ${IBAN_SHARED}`)[0]!.n).toBe(2);
    expect((await sql`select count(*)::int as n from transactions where dedupe_key = 'k-s1'`)[0]!.n).toBe(2);
    const [sha] = await sql`select sha256 from files where id = ${w.f.shared}`;
    expect(await code(sql`insert into files (household_id, sha256, name, mime, size, kind) values (${w.A}, ${sha!.sha256}, 'dup', 'x', 1, 'rep')`)).toBe("23505");
    expect(await code(sql`insert into accounts (household_id, kind, number) values (${w.A}, 'account', ${IBAN_SHARED})`)).toBe("23505");
    expect(await code(sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) values (${w.A}, ${w.acct.shared}, ${w.f.shared}, '2025-03-05', 1, 'x', 'k-s1')`)).toBe("23505");
    expect(await code(sql`insert into trades (household_id, file_id, kind, trade_date, gross, total, dedupe_key, account) values (${w.A}, ${w.f.shared}, 'buy', '2025-03-14', 1, 1, 't1', '111.111'), (${w.A}, ${w.f.shared}, 'buy', '2025-03-14', 1, 1, 't1', '111.111')`)).toBe("23505");
    expect(await code(sql`insert into holdings (household_id, file_id, as_of, isin, name, currency, units, price, value, account) values (${w.A}, ${w.f.shared}, '2025-03-31', 'CH0000000001', 'x', 'CHF', 1, 1, 1, '111.111'), (${w.A}, ${w.f.shared}, '2025-03-31', 'CH0000000001', 'x', 'CHF', 1, 1, 1, '111.111')`)).toBe("23505");
    expect(await code(sql`insert into fees (household_id, file_id, kind, fee_date, amount, dedupe_key, account) values (${w.A}, ${w.f.shared}, 'commission', '2025-03-14', 1, 'f1', '111.111'), (${w.A}, ${w.f.shared}, 'commission', '2025-03-14', 1, 'f1', '111.111')`)).toBe("23505");
    expect(await code(sql`insert into rules (household_id, field, pattern, category_id) values (${w.A}, 'merchant', 'pizzeria roma', 'food.groceries')`)).toBe("23505");
    // Through the upload path: the same bytes land once per household.
    const upload = async (who: { userId: string; householdId: string }, bytes: string) => {
      const app = new Hono<Env>();
      app.use("*", async (c, next) => (c.set("userId", who.userId), c.set("householdId", who.householdId), inRequest(appOf(sql), c, next)));
      app.route("/v1", fileRoutes());
      const form = new FormData();
      form.append("file", new File([bytes], "same.pdf"));
      return (await (await app.request("/v1/files", { method: "POST", body: form })).json()) as any;
    };
    const a1 = await upload({ userId: w.anna, householdId: w.A }, "%PDF-upload bytes");
    const b1 = await upload({ userId: w.ben, householdId: w.B }, "%PDF-upload bytes");
    const a2 = await upload({ userId: w.bea, householdId: w.A }, "%PDF-upload bytes");
    expect([!!a1.results[0].id, !!b1.results[0].id, a2.results[0]]).toEqual([true, true, { name: "same.pdf", duplicate: true }]);
    expect((await sql`select household_id, private_to from files where id in (${a1.results[0].id}, ${b1.results[0].id}) order by household_id = ${w.A} desc`).map((r) => ({ ...r }))).toEqual([{ household_id: w.A, private_to: w.anna }, { household_id: w.B, private_to: w.ben }]); // held until read (027)
    // And the job each upload queued belongs to the household.
    expect((await sql`select household_id from jobs where payload->>'fileId' = ${a1.results[0].id}`)[0]!.household_id).toBe(w.A);
    expect((await sql`select household_id from jobs where payload->>'fileId' = ${b1.results[0].id}`)[0]!.household_id).toBe(w.B);
    await sql`delete from jobs`;
    await sql`delete from files where id in (${a1.results[0].id}, ${b1.results[0].id})`;
  });

  test("two members of one household: a private account's rows are invisible to the other member on every route", async () => {
    const { sql } = db();
    await setup();
    const anna = client(sql, { userId: w.anna, householdId: w.A });
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    const shared = [w.t.s1, w.t.s2, w.t.s3, w.t.s4, w.t.s5].sort();
    const all = [...shared, w.t.p1, w.t.p2, w.t.p3, w.t.p4, w.t.p5, w.t.p6].sort();

    // Files: names, detail, raw bytes, reparse.
    expect((await anna("GET", "/files")).json.files.map((x: any) => x.name).sort()).toEqual(["gemeinsam.pdf", "privat.pdf"]);
    expect((await bea("GET", "/files")).json.files.map((x: any) => x.name)).toEqual(["gemeinsam.pdf"]);
    expect((await anna("GET", `/files/${w.f.private}`)).status).toBe(200);
    expect((await anna("GET", `/files/${w.f.private}/raw`)).status).toBe(200);
    expect(await (await anna("GET", `/files/${w.f.private}/raw`)).res.text()).toBe("%PDF-scoping private bytes");
    expect((await bea("GET", `/files/${w.f.private}`)).status).toBe(404);
    expect((await bea("GET", `/files/${w.f.private}/raw`)).status).toBe(404);
    expect((await bea("POST", `/files/${w.f.private}/reparse`)).status).toBe(404);
    expect((await anna("POST", `/files/${w.f.private}/reparse`)).status).toBe(200);
    // The shared file holds one private booking (P5): its detail shows it to anna only.
    expect(ids((await anna("GET", `/files/${w.f.shared}`)).json.transactions)).toEqual([...shared, w.t.p5].sort());
    expect(ids((await bea("GET", `/files/${w.f.shared}`)).json.transactions)).toEqual(shared);
    expect((await bea("GET", `/files/${w.f.shared}`)).json.parse).not.toBeNull();

    // Bookings: list, search, one by id.
    expect(ids((await anna("GET", "/transactions")).json.transactions)).toEqual(all);
    expect(ids((await bea("GET", "/transactions")).json.transactions)).toEqual(shared);
    expect((await bea("GET", "/transactions?q=Geheim")).json.transactions).toEqual([]);
    expect((await bea("GET", "/transactions?q=Privat")).json.transactions).toEqual([]);
    expect((await anna("GET", "/transactions?q=Geheim")).json.transactions.length).toBe(4);
    for (const p of [w.t.p1, w.t.p2, w.t.p3, w.t.p4, w.t.p5, w.t.p6]) {
      expect([(await anna("GET", `/transactions/${p}`)).status, (await bea("GET", `/transactions/${p}`)).status]).toEqual([200, 404]);
    }
    // Linked paybacks and candidates: S4's payback is private (P4), S1's candidates exclude the private P6.
    expect((await anna("GET", `/transactions/${w.t.s4}`)).json.linked.map((x: any) => x.id)).toEqual([w.t.p4]);
    expect((await bea("GET", `/transactions/${w.t.s4}`)).json.linked).toEqual([]);
    expect((await anna("GET", `/transactions/${w.t.s1}`)).json.candidates.map((x: any) => x.id).sort()).toEqual([w.t.s5, w.t.p6].sort());
    expect((await bea("GET", `/transactions/${w.t.s1}`)).json.candidates.map((x: any) => x.id)).toEqual([w.t.s5]);
    expect((await bea("GET", `/transactions/${w.t.s1}`)).json.transaction).not.toHaveProperty("owner");

    // Review inbox.
    expect(ids((await anna("GET", "/review")).json.transactions)).toEqual([w.t.s3, w.t.p3, w.t.p5].sort());
    expect(ids((await bea("GET", "/review")).json.transactions)).toEqual([w.t.s3]);
    expect([(await anna("GET", "/review")).json.total, (await bea("GET", "/review")).json.total]).toEqual([3, 1]);

    // Aggregates: spending (net of paybacks the caller may see), merchants, summary, fees, insights.
    const rowsOf = (j: any) => Object.fromEntries(j.rows.map((r: any) => [r.category, r.amount]));
    const sp = "/spending?from=2025-03&to=2025-03";
    expect(rowsOf((await anna("GET", sp)).json)).toEqual({ "food.restaurants": "-4000", "food.groceries": "-11000", "income.received": "900", "other.uncategorised": "-750" });
    expect(rowsOf((await bea("GET", sp)).json)).toEqual({ "food.restaurants": "-4000", "food.groceries": "-9000", "income.received": "400", "other.uncategorised": "-300" });
    expect((await bea("GET", sp)).json.merchants.map((m: any) => m.merchant)).toEqual(["velo shop", "pizzeria roma", "kiosk"]);
    expect((await anna("GET", sp)).json.merchants.map((m: any) => m.merchant)).toEqual(["velo shop", "geheim ag", "pizzeria roma", "privat kiosk", "kiosk", "privat im gemeinsamen file"]);
    // summary/monthly: spending 4000 + 9000 + 300 (bea) against 4000 + 6000 + 5000 + 300 + 400 + 50 (anna: all paybacks netted); income is S5, plus P6 for anna.
    expect((await bea("GET", "/summary/monthly")).json.months).toEqual([{ month: "2025-03", income: "400", spending: "13300", saved: null }]);
    expect((await anna("GET", "/summary/monthly")).json.months).toEqual([{ month: "2025-03", income: "900", spending: "15750", saved: null }]);
    expect((await anna("GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "150", n: 1 }, { year: 2025, kind: "custody", amount: "2000", n: 1 }]);
    expect((await bea("GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "150", n: 1 }]);
    const bi = (await bea("GET", "/insights?month=2025-03")).json;
    const ai = (await anna("GET", "/insights?month=2025-03")).json;
    expect(JSON.stringify(bi)).not.toContain("110.00"); // 11000 Rappen of groceries is anna's total, not bea's
    expect(JSON.stringify(ai)).not.toEqual(JSON.stringify(bi));

    // Household-level data is shared: rules, budgets, goals, CSV mappings, the classifier evaluation.
    for (const who of [anna, bea]) {
      expect((await who("GET", "/rules")).json.rules.map((x: any) => x.id)).toEqual([w.rule.a]);
      expect((await who("GET", "/budgets")).json.budgets).toEqual([{ category_id: "food.groceries", monthly_limit: "40000" }]);
      expect((await who("GET", "/goals")).json.goals.map((x: any) => x.id)).toEqual([w.goal.a]);
      expect((await who("GET", "/csv-mappings")).json.mappings).toEqual([{ name: "Konto A" }]);
      expect((await who("GET", "/review")).json.evaluation).toEqual({ holdout: 3 });
    }
    // Tokens are personal.
    expect((await anna("GET", "/tokens")).json.tokens.map((x: any) => x.id)).toEqual([w.token.anna]);
    expect((await bea("GET", "/tokens")).json.tokens.map((x: any) => x.id)).toEqual([w.token.bea]);
    expect((await bea("DELETE", `/tokens/${w.token.anna}`)).status).toBe(404);
  });

  test("a member cannot change, link or unlink another member's private bookings", async () => {
    const { sql } = db();
    await setup();
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    const anna = client(sql, { userId: w.anna, householdId: w.A });
    const before = await fingerprint(sql, w.A);
    expect((await bea("POST", `/transactions/${w.t.p1}/category`, { category: "food.restaurants", similar: true })).status).toBe(404);
    expect((await bea("POST", `/transactions/${w.t.s1}/reimbursements`, { incomeId: w.t.p6 })).status).toBe(400);
    expect((await bea("POST", `/transactions/${w.t.p1}/reimbursements`, { incomeId: w.t.s5 })).status).toBe(400);
    expect((await bea("DELETE", `/reimbursements/${w.t.p2}`)).status).toBe(200); // both bookings private
    expect((await bea("DELETE", `/reimbursements/${w.t.p4}`)).status).toBe(200); // the expense is shared, the payback is not
    expect(await fingerprint(sql, w.A)).toBe(before);
    // The owner of the private account can: link a private payback to the shared expense, then unlink S4's payback.
    expect((await anna("POST", `/transactions/${w.t.s1}/reimbursements`, { incomeId: w.t.p6 })).status).toBe(200);
    expect((await anna("DELETE", `/reimbursements/${w.t.p6}`)).status).toBe(200);
    expect((await anna("POST", `/transactions/${w.t.p3}/category`, { category: "food.restaurants" })).status).toBe(200);
    expect((await sql`select category_id, category_source from transactions where id = ${w.t.p3}`)[0]).toMatchObject({ category_id: "food.restaurants", category_source: "user" });
    expect((await sql`select count(*)::int as n from reimbursements where household_id = ${w.A}`)[0]!.n).toBe(3);
    // Back to the original state for the tests below.
    await sql`update transactions set category_id = null, category_source = null where id = ${w.t.p3}`;
  });

  test("a parse writes household_id and copies private_to from the file or the account, and a shared file cannot feed a private account", async () => {
    const { sql } = db();
    await setup();
    const anna = client(sql, { userId: w.anna, householdId: w.A });
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    const words: Extracted["pdf"] = { pages: [{ width: 1, height: 1 }], words: [{ page: 1, text: "x", x0: 0, y0: 0, x1: 1, y1: 1 }] };
    const extract = async () => ({ pdf: words, ocr: false });
    const statement = (account: string, date: string, opening: number, amount: number) =>
      ({ kind: "account", account, reconciled: true, checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }], opening, closing: opening + amount, periodStart: date, periodEnd: date,
        txns: [{ date, amount, text: "Scoping " + account, details: [], boxes: [] }] }) as unknown as ParsedDoc;
    const file = async (priv: string | null, name: string) => {
      const sha = (await blobs().put(new TextEncoder().encode(name))).sha256;
      return (await one(sql`insert into files (household_id, private_to, uploaded_by, sha256, name, mime, size, kind) values (${w.A}, ${priv}, ${priv}, ${sha}, ${name}, 'application/pdf', 5, 'rep') returning id`)).id as string;
    };
    const rowsOf = async (fileId: string) => ({
      accounts: (await sql`select distinct a.household_id, a.private_to from accounts a join statements s on s.account_id = a.id where s.file_id = ${fileId}`).map((r) => ({ ...r })),
      statements: (await sql`select household_id, private_to from statements where file_id = ${fileId}`).map((r) => ({ ...r })),
      transactions: (await sql`select household_id, private_to from transactions where file_id = ${fileId}`).map((r) => ({ ...r })),
    });

    // A shared file into a new account: everything shared.
    const f1 = await file(null, "scoping-f1");
    await parseFile(sql, f1, extract, () => statement("CH0000000011", "2025-04-01", 1000, -100));
    expect(await rowsOf(f1)).toEqual({ accounts: [{ household_id: w.A, private_to: null }], statements: [{ household_id: w.A, private_to: null }], transactions: [{ household_id: w.A, private_to: null }] });
    // A private file into a new account: the account and its rows are private to the same person.
    const f2 = await file(w.anna, "scoping-f2");
    await parseFile(sql, f2, extract, () => statement("CH0000000012", "2025-04-02", 1000, -200));
    const priv = { household_id: w.A, private_to: w.anna };
    expect(await rowsOf(f2)).toEqual({ accounts: [priv], statements: [priv], transactions: [priv] });
    // anna's private file into her own private account: its rows are private to her (a shared file is refused, see below).
    const f3 = await file(w.anna, "scoping-f3");
    await parseFile(sql, f3, extract, () => statement(IBAN_PRIVATE, "2025-04-03", 1000, -300));
    expect(await rowsOf(f3)).toEqual({ accounts: [priv], statements: [priv], transactions: [priv] });
    // Re-parsing keeps it all private.
    await parseFile(sql, f3, extract, () => statement(IBAN_PRIVATE, "2025-04-03", 1000, -300));
    expect(await rowsOf(f3)).toEqual({ accounts: [priv], statements: [priv], transactions: [priv] });
    // The other member sees f1 only.
    const names = (await bea("GET", "/files")).json.files.map((x: any) => x.name);
    expect(names).toContain("scoping-f1");
    expect(names).not.toContain("scoping-f2");
    expect(names).not.toContain("scoping-f3");
    expect((await anna("GET", "/files")).json.files.map((x: any) => x.name)).toEqual(expect.arrayContaining(["scoping-f1", "scoping-f2", "scoping-f3"]));
    expect((await bea("GET", "/transactions?q=Scoping")).json.transactions.map((x: any) => x.text)).toEqual(["Scoping CH0000000011"]);

    // Evidence of a private file: trades, holdings and fees are private; of a shared file: shared.
    const evidence = (isin: string) =>
      ({ kind: "evidence", doc: "dep", date: "2025-04-30", account: "DEPOT 9", fields: {}, boxes: [], reconciled: true, txns: [], checks: [{ name: "totals", ok: true, expected: 1, actual: 1 }],
        trades: [{ kind: "buy", date: "2025-04-30", isin, name: "Muster Fonds", units: 1, price: 1, gross: 100000, commission: 150, tax: 0, total: -100150 }],
        holdings: [{ date: "2025-04-30", isin, name: "Muster Fonds", currency: "CHF", units: 1, price: 1, value: 100000 }] }) as unknown as ParsedDoc;
    const e1 = await file(w.anna, "scoping-e1");
    const e2 = await file(null, "scoping-e2");
    await parseFile(sql, e1, extract, () => evidence("CH0000000091"));
    await parseFile(sql, e2, extract, () => evidence("CH0000000092"));
    for (const [fl, who] of [[e1, w.anna], [e2, null]] as const)
      for (const t of ["trades", "holdings", "fees"]) expect({ t, rows: (await sql.unsafe(`select household_id, private_to from ${t} where file_id = $1`, [fl])).map((r) => ({ household_id: r.household_id, private_to: r.private_to })) }).toEqual({ t, rows: [{ household_id: w.A, private_to: who }] });
    // Parses carry the household; the other member's /fees counts the shared evidence fee only.
    expect((await sql`select household_id from parses where file_id in (${f1}, ${f2}, ${f3}, ${e1}, ${e2})`).every((r) => r.household_id === w.A)).toBe(true);
    expect((await bea("GET", "/fees")).json.fees).toEqual([{ year: 2025, kind: "commission", amount: "300", n: 2 }]);
  });

  test("ingest tokens upload into the token's household, as the token's user, and die with the membership", async () => {
    const { sql } = db();
    await setup();
    const app = ingestRoute(sqlDeps(sql));
    const mint = async (user: string, household: string, name: string) => {
      const token = `mf_${name}`;
      await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${household}, ${user}, ${name}, ${hashToken(token)})`;
      return token;
    };
    const post = (token: string, bytes: string) => {
      const form = new FormData();
      form.append("file", new File([bytes], "tok.pdf"));
      return app.fetch(new Request("http://x/api/ingest", { method: "POST", body: form, headers: { authorization: `Bearer ${token}` } }));
    };
    const [beaTok, benTok] = [await mint(w.bea, w.A, "tok-bea"), await mint(w.ben, w.B, "tok-ben")];
    expect((await post(beaTok, "%PDF-token bytes bea")).status).toBe(200);
    expect((await post(benTok, "%PDF-token bytes ben")).status).toBe(200);
    expect((await sql`select household_id, private_to from files where sha256 = ${(await blobs().put(new TextEncoder().encode("%PDF-token bytes bea"))).sha256}`).map((r) => ({ ...r }))).toEqual([{ household_id: w.A, private_to: w.bea }]); // held until read (027)
    expect((await sql`select household_id from files where sha256 = ${(await blobs().put(new TextEncoder().encode("%PDF-token bytes ben"))).sha256}`).map((r) => r.household_id)).toEqual([w.B]);
    expect((await sql`select uploaded_by from files where sha256 = ${(await blobs().put(new TextEncoder().encode("%PDF-token bytes bea"))).sha256}`)[0]!.uploaded_by).toBe(w.bea);
    expect((await sql`select uploaded_by from files where sha256 = ${(await blobs().put(new TextEncoder().encode("%PDF-token bytes ben"))).sha256}`)[0]!.uploaded_by).toBe(w.ben);
    expect(await sqlDeps(sql).find(hashToken(beaTok))).toEqual({ tokenId: expect.any(String), userId: w.bea, householdId: w.A });
    // Once read (released, 027), the upload is visible to the household's members, not to the other household.
    await sql`update files set private_to = null, sharing = 'auto' where sharing = 'pending'`;
    expect((await client(sql, { userId: w.anna, householdId: w.A })("GET", "/files")).json.files.map((x: any) => x.name)).toContain("tok.pdf");
    expect((await client(sql, { userId: w.ben, householdId: w.B })("GET", "/files")).json.files.filter((x: any) => x.name === "tok.pdf").length).toBe(1);
    // bea leaves household A: her token stops working at once.
    await sql`delete from memberships where household_id = ${w.A} and user_id = ${w.bea}`;
    expect((await post(beaTok, "%PDF-token bytes bea 2")).status).toBe(401);
    await sql`insert into memberships (household_id, user_id, role) values (${w.A}, ${w.bea}, 'member')`;
    expect((await post(beaTok, "%PDF-token bytes bea 3")).status).toBe(200);
  });

  test("categorise: a household job covers all of its bookings (private ones too) and no other household's; old {owner} payloads resolve once", async () => {
    const { sql } = db();
    await setup();
    // A rule for the private kiosk, and an unlabelled booking in each household.
    const kiosk = merchantKey(counterparty("Privat Kiosk", []));
    await sql`insert into rules (household_id, field, pattern, category_id) values (${w.A}, 'merchant', ${kiosk}, 'food.restaurants')`;
    const before = await sql`select id, category_id, category_source from transactions where household_id = ${w.B} order by id`;
    const r = await categoriseHousehold(sql, w.A);
    expect(r.total).toBe(14); // A: 11 from the world and 3 parsed above (all private ones included)
    expect((await sql`select category_id, category_source from transactions where id = ${w.t.p3}`)[0]).toMatchObject({ category_id: "food.restaurants", category_source: "rule" });
    expect(await sql`select id, category_id, category_source from transactions where household_id = ${w.B} order by id`).toEqual(before);
    expect((await sql`select household_id, user_id from settings where key = 'classifier_eval' order by household_id`).map((x) => ({ ...x }))).toEqual([{ household_id: w.A, user_id: null }]);
    expect((await sql`select count(*)::int as n from settings where key = 'classifier_eval' and household_id = ${w.A}`)[0]!.n).toBe(1);
    await sql`update transactions set category_id = null, category_source = null where id = ${w.t.p3}`;

    // Payloads: new and old, resolved to a household once.
    // The worker reads the household from the job's own column (007, 008 and 009 backfill it from an `owner` payload).
    expect(householdOfJob({ householdId: null, payload: { householdId: w.A } })).toBe(w.A);
    expect(householdOfJob({ householdId: w.B, payload: { owner: "hh-b" } })).toBe(w.B);
    expect(() => householdOfJob({ householdId: null, payload: { owner: "nobody" } })).toThrow("no known household");
    expect(() => householdOfJob({ householdId: null, payload: {} })).toThrow("no known household");
    await categoriseHousehold(sql, householdOfJob({ householdId: w.A, payload: { owner: "hh-a" } })); // an {owner} job queued before 008
    expect((await sql`select category_id from transactions where id = ${w.t.p3}`)[0]!.category_id).toBe("food.restaurants");
    // One pending categorise per household, deduplicated on the household id.
    await enqueueCategorise(sql, w.A);
    await enqueueCategorise(sql, w.A);
    await enqueueCategorise(sql, w.B);
    expect((await sql`select household_id, payload from jobs where kind = 'categorise' order by household_id = ${w.A} desc`).map((j) => ({ h: j.household_id, p: j.payload }))).toEqual([
      { h: w.A, p: { householdId: w.A } },
      { h: w.B, p: { householdId: w.B } },
    ]);
    await sql`delete from jobs`;
  });

  test("a user who belongs to no household gets a new one at the next request (stage 4)", async () => {
    const { sql } = db();
    const ISS = "https://idp.example/";
    const app = new Hono<Env>();
    app.use("/v1/*", authMiddleware(sql, "scoping-token", ISS));
    app.get("/v1/me", (c) => c.json({ userId: c.get("userId"), householdId: c.get("householdId") }));
    const headers = { authorization: "Bearer scoping-token", "x-finance-iss": ISS, "x-finance-sub": "s-nohouse", "x-finance-username": "nohouse" };
    const first = await app.request("/v1/me", { headers });
    expect(first.status).toBe(200);
    const me = await resolveIdentity(sql, { iss: ISS, sub: "s-nohouse", username: "nohouse" }, ISS);
    await sql`delete from memberships where user_id = ${me.userId}`;
    const again = await app.request("/v1/me", { headers });
    expect(again.status).toBe(200);
    const back = (await again.json()) as { userId: string; householdId: string };
    expect(back.userId).toBe(me.userId);
    expect(back.householdId).not.toBe(me.householdId);
  });

  // ---- Review fixes: private rows never reach, overwrite or train on what a housemate does ----
  const words: Extracted["pdf"] = { pages: [{ width: 1, height: 1 }], words: [{ page: 1, text: "x", x0: 0, y0: 0, x1: 1, y1: 1 }] };
  const extract = async () => ({ pdf: words, ocr: false });
  const REGISTERED = "this account number is already registered in your household";
  const newFile = async (sql: Sql, household: string, priv: string | null, name: string, kind: string, bytes: string, uploadedBy: string | null = null) => {
    const sha = (await blobs().put(new TextEncoder().encode(bytes))).sha256;
    return (await one(sql`insert into files (household_id, private_to, uploaded_by, sha256, name, mime, size, kind) values (${household}, ${priv}, ${uploadedBy}, ${sha}, ${name}, 'application/pdf', 5, ${kind}) returning id`)).id as string;
  };
  const camt = (iban: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr><Stmt><Id>S</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct><Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2025-06-01</Dt></Dt></Bal><Ntry><Amt Ccy="CHF">42.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2025-06-10</Dt></BookgDt><ValDt><Dt>2025-06-10</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Pizzeria Roma</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry><Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">957.25</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2025-06-30</Dt></Dt></Bal></Stmt></BkToCstmrStmt></Document>`;
  const csvMapping: CsvMapping = { name: "Example Bank", account: "CH93 0076 2011 6238 5295 7", accountAnchor: { line: 0, column: 2 }, delimiter: ";", skipLines: 2, openingBalance: { line: 0, column: 1 }, closingBalance: { line: 1, column: 1 },
    columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" }, dateFormat: "DD.MM.YYYY", number: { thousands: "'", decimal: "." }, sign: "signed", order: "oldest-first" };
  const csvJun = ["Opening;1'000.00;CH93 0076 2011 6238 5295 7", "Closing;957.25", "Date;Text;Amount;Balance", "10.06.2025;Pizzeria Roma;-42.75;957.25"].join("\n");

  test("a statement for a housemate's private account stores nothing, leaves the account as it was and keeps the upload visible", async () => {
    const { sql } = db();
    await setup();
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    expect((await bea("PUT", "/csv-mappings", csvMapping)).status).toBe(200);
    const acctBefore = JSON.stringify(await sql`select * from accounts where id = ${w.acct.private}`);
    const stBefore = (await sql`select count(*)::int as n from statements where account_id = ${w.acct.private}`)[0]!.n;
    const pdf = (kind: string) => ({ kind, account: IBAN_PRIVATE, reconciled: true, checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }], opening: 100000, closing: 95725, periodStart: "2025-06-01", periodEnd: "2025-06-30",
      txns: [{ date: "2025-06-10", amount: -4275, text: "Pizzeria Roma", details: [], boxes: [] }] }) as unknown as ParsedDoc;
    const run = async (name: string, kind: string, bytes: string, parse?: () => ParsedDoc, priv: string | null = null, by: string | null = w.bea) => {
      const f = await newFile(sql, w.A, priv, name, kind, bytes, by);
      await parseFile(sql, f, extract, parse);
      return f;
    };
    for (const [name, f] of [
      ["pdf", await run("fremd.pdf", "rep", "fix1 pdf", () => pdf("card"))], // a card bill would overwrite the account's kind
      ["camt", await run("fremd.xml", "camt053", camt(IBAN_PRIVATE))],
      ["csv", await run("fremd.csv", "csv", csvJun)],
      ["own private file of the other member", await run("fremd2.pdf", "rep", "fix1 pdf2", () => pdf("account"), w.bea)],
    ] as const) {
      const rows = {
        statements: (await sql`select 1 from statements where file_id = ${f}`).length,
        transactions: (await sql`select 1 from transactions where file_id = ${f}`).length,
        file: (await sql`select private_to from files where id = ${f}`)[0]!.private_to,
        parse: (await sql`select status, checks from parses where file_id = ${f} and current`)[0]!,
      };
      expect({ name, statements: rows.statements, transactions: rows.transactions }).toEqual({ name, statements: 0, transactions: 0 });
      expect({ name, file: rows.file }).toEqual({ name, file: name.startsWith("own") ? w.bea : null }); // never re-tagged to anna
      expect({ name, status: rows.parse.status }).toEqual({ name, status: "review" });
      const failed = (rows.parse.checks as { name: string; ok: boolean }[]).filter((c) => !c.ok).map((c) => c.name);
      expect({ name, failed }).toEqual({ name, failed: [REGISTERED] });
      expect(JSON.stringify(rows.parse.checks)).not.toMatch(/anna|private|privat/i);
    }
    expect(JSON.stringify(await sql`select * from accounts where id = ${w.acct.private}`)).toBe(acctBefore);
    expect((await sql`select count(*)::int as n from statements where account_id = ${w.acct.private}`)[0]!.n).toBe(stBefore);
    // bea still sees her uploads, with their review parse.
    expect((await bea("GET", "/files")).json.files.map((x: any) => x.name)).toEqual(expect.arrayContaining(["fremd.pdf", "fremd.xml", "fremd.csv", "fremd2.pdf"]));
    // anna's own private file into her own private account still books.
    const own = await run("eigen.pdf", "rep", "fix1 own", () => pdf("account"), w.anna, w.anna);
    expect((await sql`select private_to from transactions where file_id = ${own}`).map((r) => r.private_to)).toEqual([w.anna]);
    // A legacy file (no recorded uploader) cannot feed a private account, even when it is private to the owner.
    const legacy = await run("alt.pdf", "rep", "fix1 legacy", () => pdf("account"), w.anna, null);
    expect({ rows: (await sql`select 1 from transactions where file_id = ${legacy}`).length, status: (await sql`select status from parses where file_id = ${legacy} and current`)[0]!.status }).toEqual({ rows: 0, status: "review" });
  });

  test("the owner's own upload of a shared file feeds her private account and both become private to her; shared accounts take any member's file", async () => {
    const { sql } = db();
    await setup();
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    const stmt = (account: string, date: string, opening: number, amount: number) =>
      ({ kind: "account", account, reconciled: true, checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }], opening, closing: opening + amount, periodStart: date, periodEnd: date,
        txns: [{ date, amount, text: "Upload " + date, details: [], boxes: [] }] }) as unknown as ParsedDoc;
    // anna uploads (a shared file, uploaded_by anna) for her private account.
    const mine = await newFile(sql, w.A, null, "meins.pdf", "rep", "up mine", w.anna);
    await parseFile(sql, mine, extract, () => stmt(IBAN_PRIVATE, "2025-07-01", 1000, -100));
    expect((await sql`select private_to from transactions where file_id = ${mine}`).map((r) => r.private_to)).toEqual([w.anna]);
    expect((await sql`select private_to from statements where file_id = ${mine}`).map((r) => r.private_to)).toEqual([w.anna]);
    expect((await sql`select private_to from files where id = ${mine}`)[0]!.private_to).toBe(w.anna);
    expect((await bea("GET", "/files")).json.files.map((x: any) => x.name)).not.toContain("meins.pdf");
    // bea uploading the same statement is refused and stays visible to her; the account kind is untouched.
    const theirs = await newFile(sql, w.A, null, "deins.pdf", "rep", "up theirs", w.bea);
    await parseFile(sql, theirs, extract, () => stmt(IBAN_PRIVATE, "2025-07-02", 900, -100));
    expect((await sql`select 1 from transactions where file_id = ${theirs}`).length).toBe(0);
    expect((await sql`select private_to from files where id = ${theirs}`)[0]!.private_to).toBeNull();
    expect((await bea("GET", "/files")).json.files.map((x: any) => x.name)).toContain("deins.pdf");
    // A shared account is open to every member and the file stays shared.
    const open = await newFile(sql, w.A, null, "offen.pdf", "rep", "up open", w.bea);
    await parseFile(sql, open, extract, () => stmt(IBAN_SHARED, "2025-07-03", 1000, -100));
    expect((await sql`select private_to from transactions where file_id = ${open}`).map((r) => r.private_to)).toEqual([null]);
    expect((await sql`select private_to from files where id = ${open}`)[0]!.private_to).toBeNull();
  });

  test("uploads record their uploader: web upload, zip entries and ingest tokens", async () => {
    const { sql } = db();
    await setup();
    const who = { householdId: w.A, userId: w.bea };
    const { zipSync } = await import("fflate");
    const zip = zipSync({ "a.csv": new TextEncoder().encode("nope"), "b.pdf": new TextEncoder().encode("%PDF-zip entry b"), "c.pdf": new TextEncoder().encode("%PDF-zip entry c") });
    const out = await ingest(sql, who, "bundle.zip", zip);
    const ids = out.filter((o) => o.id).map((o) => o.id!);
    expect(ids.length).toBe(2);
    expect((await sql`select uploaded_by from files where id in ${sql(ids)}`).map((r) => r.uploaded_by)).toEqual([w.bea, w.bea]);
    const form = new FormData();
    form.append("file", new File(["%PDF-web upload bytes"], "web.pdf"));
    const app = new Hono<Env>();
    app.use("*", async (c, next) => (c.set("userId", w.anna), c.set("householdId", w.A), inRequest(appOf(sql), c, next)));
    app.route("/v1", fileRoutes());
    expect((await app.request("/v1/files", { method: "POST", body: form })).status).toBe(200);
    expect((await sql`select uploaded_by from files where sha256 = ${(await blobs().put(new TextEncoder().encode("%PDF-web upload bytes"))).sha256}`)[0]!.uploaded_by).toBe(w.anna);
  });

  test("the overlap check considers only statements the file's viewer may see", async () => {
    const { sql } = db();
    await setup();
    const period = { start: "2025-03-01", end: "2025-03-31", kind: "camt053" };
    const run = (viewer: string | null) => drizzle(sql).transaction((tx) => coverageOf(tx, w.A, IBAN_PRIVATE, "CHF", period, w.f.shared, viewer));
    expect((await run(w.anna)).ok).toBe(false); // anna's own private statement overlaps
    expect((await run(w.bea)).ok).toBe(true);
    expect((await run(null)).ok).toBe(true);
  });

  test("a duplicate upload answers the same whether the existing file is shared or private to someone else", async () => {
    const { sql } = db();
    await setup();
    const bea = { householdId: w.A, userId: w.bea };
    const dupShared = await ingest(sql, bea, "x.pdf", new TextEncoder().encode("%PDF-scoping shared bytes"));
    const dupPrivate = await ingest(sql, bea, "x.pdf", new TextEncoder().encode("%PDF-scoping private bytes"));
    expect(dupShared).toEqual([{ name: "x.pdf", duplicate: true }]);
    expect(dupPrivate).toEqual(dupShared);
    expect(JSON.stringify(dupPrivate)).not.toContain("privat.pdf");
  });

  test("category with similar:true on a private booking changes that booking only: no household rule, no recategorise", async () => {
    const { sql } = db();
    await setup();
    const anna = client(sql, { userId: w.anna, householdId: w.A });
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    await sql`delete from jobs`;
    const rulesBefore = JSON.stringify((await bea("GET", "/rules")).json);
    const ruleCount = (await bea("GET", "/rules")).json.rules.length;
    const sharedBefore = JSON.stringify(await sql`select id, category_id, category_source from transactions where household_id = ${w.A} and private_to is null order by id`);
    const r = await anna("POST", `/transactions/${w.t.p3}/category`, { category: "food.restaurants", similar: true });
    expect({ status: r.status, json: r.json }).toEqual({ status: 200, json: { ok: true } });
    expect((await sql`select category_id, category_source from transactions where id = ${w.t.p3}`)[0]).toMatchObject({ category_id: "food.restaurants", category_source: "user" });
    expect(JSON.stringify((await bea("GET", "/rules")).json)).toBe(rulesBefore);
    expect((await sql`select count(*)::int as n from rules where household_id = ${w.A}`)[0]!.n).toBe(ruleCount);
    expect((await sql`select count(*)::int as n from jobs where kind = 'categorise'`)[0]!.n).toBe(0);
    expect(JSON.stringify(await sql`select id, category_id, category_source from transactions where household_id = ${w.A} and private_to is null order by id`)).toBe(sharedBefore);
    // A shared booking keeps the old behaviour: a rule and a recategorise.
    expect((await anna("POST", `/transactions/${w.t.s3}/category`, { category: "food.restaurants", similar: true })).status).toBe(200);
    expect((await bea("GET", "/rules")).json.rules.length).toBe(ruleCount + 1);
    expect((await sql`select count(*)::int as n from jobs where kind = 'categorise'`)[0]!.n).toBe(1);
    await sql`delete from jobs`;
    await sql`delete from rules where household_id = ${w.A} and pattern = ${merchantKey(counterparty("Kiosk", []))}`;
    await sql`update transactions set category_id = null, category_source = null where id in (${w.t.p3}, ${w.t.s3})`;
  });

  test("a payback link counts only when the caller sees both bookings: a private expense leaves the shared income ordinary income", async () => {
    const { sql } = db();
    await setup();
    const anna = client(sql, { userId: w.anna, householdId: w.A });
    const bea = client(sql, { userId: w.bea, householdId: w.A });
    const read = async (who: typeof bea) => JSON.stringify([(await who("GET", "/spending?from=2025-03&to=2025-03")).json, (await who("GET", "/insights?month=2025-03")).json, (await who("GET", "/summary/monthly")).json]);
    const beaBefore = await read(bea);
    const annaBefore = await read(anna);
    // anna's private expense P3 (-400) paid back by the shared income S5 (+400).
    expect((await anna("POST", `/transactions/${w.t.p3}/reimbursements`, { incomeId: w.t.s5 })).status).toBe(200);
    expect(await read(bea)).toBe(beaBefore);
    expect(await read(anna)).not.toBe(annaBefore); // for anna the link nets
    expect((await bea("GET", `/transactions/${w.t.s1}`)).json.candidates.map((x: any) => x.id)).toContain(w.t.s5); // still a candidate for bea
    expect((await anna("DELETE", `/reimbursements/${w.t.s5}`)).status).toBe(200);
    expect(await read(anna)).toBe(annaBefore);
    expect(await read(bea)).toBe(beaBefore);
  });

  test("the classifier trains and is evaluated on shared bookings only", async () => {
    const { sql } = db();
    const hh = (await one(sql`insert into households (name, legacy_owner) values ('hh-c', 'hh-c') returning id`)).id as string;
    const [u1, u2] = [(await one(sql`insert into users (username) values ('cara') returning id`)).id as string, (await one(sql`insert into users (username) values ('carl2') returning id`)).id as string];
    await sql`insert into memberships (household_id, user_id, role) values (${hh}, ${u1}, 'admin'), (${hh}, ${u2}, 'member')`;
    const f = await newFile(sql, hh, null, "c.pdf", "rep", "classifier file");
    const acct = async (priv: string | null, n: string) => (await one(sql`insert into accounts (household_id, private_to, kind, number) values (${hh}, ${priv}, 'account', ${n}) returning id`)).id as string;
    const [shared, priv] = [await acct(null, "CHC1"), await acct(u1, "CHC2")];
    let n = 0;
    const add = (a: string, p: string | null, text: string) => sql`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, dedupe_key) values (${hh}, ${p}, ${a}, ${f}, '2025-03-01', -100, ${text}, ${"c" + n++})`;
    await sql`insert into rules (household_id, field, pattern, category_id) values (${hh}, 'merchant', ${merchantKey(counterparty("Kiosk Nord", []))}, 'food.restaurants'), (${hh}, 'merchant', ${merchantKey(counterparty("Geheim Bar", []))}, 'food.groceries')`;
    for (let i = 0; i < 10; i++) await add(shared, null, "Kiosk Nord");
    await categoriseHousehold(sql, hh);
    const other = client(sql, { userId: u2, householdId: hh });
    const evalOf = async () => {
      const { at, ...rest } = (await other("GET", "/review")).json.evaluation;
      expect(at).toBeTruthy();
      return rest;
    };
    const before = await evalOf();
    expect(before.holdout).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) await add(priv, u1, "Geheim Bar");
    await categoriseHousehold(sql, hh);
    expect(await evalOf()).toEqual(before);
    // Private bookings still get their rule labels.
    expect((await sql`select category_id from transactions where household_id = ${hh} and private_to is not null`).every((r) => r.category_id === "food.groceries")).toBe(true);
  });

  // ---- Second review round ----
  const stmtDoc = (account: string, date: string, opening: number, amount: number, text = "Zweite Runde") =>
    ({ kind: "account", account, reconciled: true, checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }], opening, closing: opening + amount, periodStart: date, periodEnd: date,
      txns: [{ date, amount, text, details: [], boxes: [] }] }) as unknown as ParsedDoc;
  const stmtXml = (iban: string, day: string) =>
    `<Stmt><Id>S${iban}</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct><Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${day}</Dt></Dt></Bal><Ntry><Amt Ccy="CHF">42.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Pizzeria Roma</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry><Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">957.25</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${day}</Dt></Dt></Bal></Stmt>`;
  const camtOf = (...stmts: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr>${stmts.join("")}</BkToCstmrStmt></Document>`;
  const snapshotRows = async (sql: Sql, fileId: string) =>
    JSON.stringify([await sql`select id, account_id, private_to, amount from transactions where file_id = ${fileId} order by id`, await sql`select id, account_id, private_to from statements where file_id = ${fileId} order by id`]);
  const failedChecks = async (sql: Sql, fileId: string) =>
    ((await sql`select checks from parses where file_id = ${fileId} and current`)[0]!.checks as { name: string; ok: boolean }[]).filter((c) => !c.ok).map((c) => c.name);

  test("a reparse of a file that is now foreign to a private account keeps its bookings and records a review parse", async () => {
    const { sql } = db();
    await setup();
    const doc = stmtDoc("CH0000000071", "2025-08-01", 1000, -100);
    const f = await newFile(sql, w.A, null, "reparse.pdf", "rep", "reparse pdf", w.bea);
    await parseFile(sql, f, extract, () => doc);
    const before = await snapshotRows(sql, f);
    expect(JSON.parse(before)[0].length).toBe(1);
    await sql`update accounts set private_to = ${w.anna} where household_id = ${w.A} and number = 'CH0000000071'`;
    await parseFile(sql, f, extract, () => doc);
    expect(await snapshotRows(sql, f)).toBe(before);
    expect(await failedChecks(sql, f)).toEqual([REGISTERED]);
    expect((await sql`select status from parses where file_id = ${f} and current`)[0]!.status).toBe("review");
    // The same through camt.053, including a file that holds one foreign and one own statement.
    const x = "CH4431999123000889012";
    const c = await newFile(sql, w.A, null, "reparse.xml", "camt053", camtOf(stmtXml(x, "2025-08-02")), w.bea);
    await parseFile(sql, c, extract);
    const camtBefore = await snapshotRows(sql, c);
    expect(JSON.parse(camtBefore)[0].length).toBe(1);
    await sql`update accounts set private_to = ${w.anna} where household_id = ${w.A} and number = ${x}`;
    await parseFile(sql, c, extract);
    expect(await snapshotRows(sql, c)).toBe(camtBefore);
    expect(await failedChecks(sql, c)).toEqual([REGISTERED]);
  });

  test("an evidence reparse never deletes a housemate's private fee, and evidence keys stay household-wide", async () => {
    const { sql } = db();
    await setup();
    const { feeRows } = await import("./fee-key");
    const trade = { kind: "buy", date: "2025-05-14", isin: "CH0000000077", name: "Muster Fonds", units: 1, price: 1, gross: 100000, commission: 150, tax: 0, total: -100150 };
    const evidence = (account?: string) => ({ kind: "evidence", doc: "dep", date: "2025-05-31", account, fields: {}, boxes: [], reconciled: true, txns: [], holdings: [], trades: [trade], checks: [{ name: "totals", ok: true, expected: 1, actual: 1 }] }) as unknown as ParsedDoc;
    const legacyKey = feeRows(evidence() as never)[0]!.dedupeKey; // a depot-less fee has the legacy key as its key
    const annaFile = await newFile(sql, w.A, w.anna, "fee-anna.pdf", "dep", "fee anna", w.anna);
    await sql`insert into fees (household_id, private_to, file_id, kind, fee_date, amount, dedupe_key) values (${w.A}, ${w.anna}, ${annaFile}, 'commission', '2025-05-14', 150, ${legacyKey})`;
    const beaFile = await newFile(sql, w.A, null, "fee-bea.pdf", "dep", "fee bea", w.bea);
    await parseFile(sql, beaFile, extract, () => evidence("DEPOT 7"));
    expect((await sql`select private_to, account from fees where file_id = ${annaFile}`).map((r) => ({ ...r }))).toEqual([{ private_to: w.anna, account: null }]);
    expect((await sql`select private_to, account from fees where file_id = ${beaFile}`).map((r) => ({ ...r }))).toEqual([{ private_to: null, account: "DEPOT 7" }]);
    // Known limit: an identical trade recorded privately first makes the other member's identical shared row a silent no-op.
    await sql`delete from trades where file_id = ${beaFile}`;
    await sql`insert into trades (household_id, private_to, file_id, kind, trade_date, isin, gross, total, dedupe_key) values (${w.A}, ${w.anna}, ${annaFile}, 'buy', '2025-05-14', 'CH0000000077', 100000, -100150, ${"buy|2025-05-14|CH0000000077|1|-100150"})`;
    await parseFile(sql, beaFile, extract, () => evidence("DEPOT 7"));
    expect((await sql`select count(*)::int as n from trades where file_id = ${beaFile}`)[0]!.n).toBe(0);
  });

  test("rows of an account take private_to from that account, on the first parse and on a reparse of a mixed camt file", async () => {
    const { sql } = db();
    await setup();
    const priv = "CH6309000000250097798";
    const shared = "CH5204835012345678009";
    await sql`insert into accounts (household_id, private_to, kind, number) values (${w.A}, ${w.anna}, 'account', ${priv})`;
    const f = await newFile(sql, w.A, null, "gemischt.xml", "camt053", camtOf(stmtXml(priv, "2025-09-01"), stmtXml(shared, "2025-09-02")), w.anna);
    const rows = async () => (await sql`select a.number, t.private_to as t, s.private_to as s from transactions t join accounts a on a.id = t.account_id join statements s on s.file_id = t.file_id and s.account_id = a.id where t.file_id = ${f} order by a.number`).map((r) => ({ ...r }));
    const expected = [{ number: priv, t: w.anna, s: w.anna }, { number: shared, t: null, s: null }].sort((a, b) => a.number.localeCompare(b.number));
    await parseFile(sql, f, extract);
    expect(await rows()).toEqual(expected);
    await parseFile(sql, f, extract); // the file is private to anna by now; the shared account's rows stay shared
    expect(await rows()).toEqual(expected);
  });

  test("a shared booking is labelled from shared data only: a private IBAN or private payroll changes nothing for it", async () => {
    const { sql } = db();
    const hh = (await one(sql`insert into households (name, legacy_owner) values ('hh-d', 'hh-d') returning id`)).id as string;
    const u = (await one(sql`insert into users (username) values ('dora') returning id`)).id as string;
    await sql`insert into memberships (household_id, user_id, role) values (${hh}, ${u}, 'admin')`;
    const f = await newFile(sql, hh, null, "d.pdf", "rep", "label file");
    const acct = async (priv: string | null, n: string) => (await one(sql`insert into accounts (household_id, private_to, kind, number) values (${hh}, ${priv}, 'account', ${n}) returning id`)).id as string;
    const [sh, pr] = [await acct(null, "CH1111111111111111111"), await acct(u, "CH2222222222222222222")];
    let n = 0;
    const add = async (a: string, p: string | null, date: string, amount: number, text: string) =>
      (await one(sql`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, dedupe_key) values (${hh}, ${p}, ${a}, ${f}, ${date}, ${amount}, ${text}, ${"d" + n++}) returning id`)).id as string;
    const toPrivateIban = await add(sh, null, "2025-05-01", -1000, "Zahlung an CH2222222222222222222");
    const toSharedIban = await add(sh, null, "2025-05-02", -1000, "Zahlung an CH1111111111111111111");
    const privToPrivateIban = await add(pr, u, "2025-05-03", -1000, "Zahlung an CH2222222222222222222");
    for (const m of ["2025-01", "2025-02", "2025-03", "2025-04"]) await add(pr, u, m + "-25", 600000, "Gutschrift Muster AG");
    const sharedFromPayroll = await add(sh, null, "2025-05-25", 600000, "Gutschrift Muster AG");
    const privPayroll = await add(pr, u, "2025-05-26", 600000, "Gutschrift Muster AG");
    await categoriseHousehold(sql, hh);
    const cat = async (id: string) => (await sql`select category_id, category_source from transactions where id = ${id}`)[0]!;
    expect(await cat(toPrivateIban)).not.toMatchObject({ category_id: "transfer.own" });
    expect(await cat(toSharedIban)).toMatchObject({ category_id: "transfer.own", category_source: "transfer" });
    expect(await cat(sharedFromPayroll)).not.toMatchObject({ category_id: "income.salary" });
    // Private bookings may use the whole household's context.
    expect(await cat(privToPrivateIban)).toMatchObject({ category_id: "transfer.own" });
    expect(await cat(privPayroll)).toMatchObject({ category_id: "income.salary" });
  });
});
