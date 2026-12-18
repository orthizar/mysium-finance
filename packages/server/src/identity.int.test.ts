import type { CsvMapping, ParsedDoc, Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { type Env, type Identity } from "./identity";

import { addFile, asOwner, freshDb, integration, authMiddleware, resolveIdentity, ingest, parseFile, sqlDeps, appOf } from "./int-support";
import { inRequest } from "./request";

import { csvRoutes } from "./routes/csv";
import { fileRoutes } from "./routes/files";
import { money } from "./routes/money";
import { hashToken, tokenRoutes } from "./routes/tokens";

/** A top-level database test: skipped without DATABASE_URL, a failure under REQUIRE_DATABASE (the suite itself creates its own databases). */
const dbTest = (name: string, fn: () => Promise<void>) => integration(name, () => void test(name, fn, 30_000));

// Identity resolution (RFC 0001 stage 1) and the dual-write of household_id, against a real database.
// Synthetic data only.
const ISS = "https://idp.example/";
const who = (sub: string, username: string, over: Partial<Identity> = {}): Identity => ({ iss: ISS, sub, username, ...over });
const one = async (q: Promise<any[]>) => (await q)[0]!;

/** An installation upgraded from before 007: `owner`-keyed data exists for these owners and 007 has backfilled unclaimed users. */
async function migratedDb(...owners: string[]) {
  const fresh = await freshDb({ migrate: false });
  const { migrate } = await import("@finance/core");
  // The pre-007 world: migrate fully, then re-create what 007 would have made for these owners from scratch.
  await migrate(fresh.sql);
  for (const o of owners) {
    const [u] = await fresh.sql`insert into users (username) values (${o}) returning id`;
    const [h] = await fresh.sql`insert into households (name, legacy_owner) values (${o}, ${o}) returning id`;
    await fresh.sql`insert into memberships (household_id, user_id, role) values (${h!.id}, ${u!.id}, 'admin')`;
  }
  return fresh;
}

/** The `legacy_owner` of a resolved household: the string older data and queued jobs name it by. */
const legacy = async (sql: Sql, r: { householdId: string }) => (await one(sql`select legacy_owner from households where id = ${r.householdId}`)).legacy_owner as string;

integration("identity resolution", (db) => {
  test("first sign-in creates a user, a household named after them and an admin membership", async () => {
    const { sql } = db();
    const r = await resolveIdentity(sql, who("s-first", "first"), ISS);
    const [u] = await sql`select * from users where id = ${r.userId}`;
    expect(u).toMatchObject({ oidc_issuer: ISS, oidc_subject: "s-first", username: "first" });
    const [h] = await sql`select h.name, h.legacy_owner, m.role from households h join memberships m on m.household_id = h.id where h.id = ${r.householdId} and m.user_id = ${r.userId}`;
    expect({ ...h }).toEqual({ name: "first", legacy_owner: "first", role: "admin" });
  });

  test("the same (iss, sub) twice is the same user; a different issuer with the same sub is another user", async () => {
    const { sql } = db();
    const a = await resolveIdentity(sql, who("s-twice", "twice"), ISS);
    const b = await resolveIdentity(sql, who("s-twice", "twice"), ISS);
    expect(b).toEqual(a);
    const other = await resolveIdentity(sql, { ...who("s-twice", "twice"), iss: "https://other.example/" }, ISS);
    expect(other.userId).not.toBe(a.userId);
    expect(other.householdId).not.toBe(a.householdId);
  });

  test("a renamed IdP username keeps the same user and the same data (owner stays the legacy_owner)", async () => {
    const { sql } = db();
    const a = await resolveIdentity(sql, who("s-rename", "before", { name: "Anna Muster" }), ISS);
    const b = await resolveIdentity(sql, who("s-rename", "after"), ISS);
    expect(b).toEqual(a);
    expect(await legacy(sql, b)).toBe("before");
    expect(await one(sql`select username, display_name from users where id = ${a.userId}`)).toMatchObject({ username: "after", display_name: "Anna Muster" });
    // Somebody taking the old name gets a household of their own, never the old data.
    const c = await resolveIdentity(sql, who("s-squatter", "before"), ISS);
    expect(c.userId).not.toBe(a.userId);
    expect(c.householdId).not.toBe(a.householdId);
    expect(await legacy(sql, c)).not.toBe("before");
    expect((await legacy(sql, c)).startsWith("before#")).toBe(true);
  });

  test("composed and decomposed usernames are one user", async () => {
    const { sql } = db();
    const a = await resolveIdentity(sql, who("s-nfc", "müller".normalize("NFC")), ISS);
    const [{ n }] = await sql`select count(*)::int as n from users where oidc_subject = 's-nfc'`;
    expect(n).toBe(1);
    expect(await legacy(sql, a)).toBe("müller");
  });

  test("the legacy header resolves a user without binding anything, and creates an unbound one when missing", async () => {
    const { sql } = db();
    const a = await resolveIdentity(sql, { username: "legacy-new" }, ISS);
    const b = await resolveIdentity(sql, { username: "legacy-new" }, ISS);
    expect(b).toEqual(a);
    expect(await one(sql`select oidc_issuer, oidc_subject from users where id = ${a.userId}`)).toEqual({ oidc_issuer: null, oidc_subject: null });
    // The same person signing in later with OIDC claims that row, and keeps the data.
    const c = await resolveIdentity(sql, who("s-legacy", "legacy-new"), ISS);
    expect(c).toEqual(a);
  });
});

dbTest("claiming a migrated user", async () => {
  const fresh = await migratedDb("claim-a", "claim-b", "claim-c", "claim-d", "claim-e", "claim-f", "Claim-Case");
  const { sql } = fresh;
  try {
    const owned = async (name: string) => one(sql`select u.id as user_id, m.household_id from users u join memberships m on m.user_id = u.id where u.username = ${name}`);

    // Matching issuer and exact username: claimed once, same user and household as the migrated ones.
    const mig = await owned("claim-a");
    const r = await resolveIdentity(sql, who("s-a", "claim-a", { name: "A" }), ISS);
    expect(r).toEqual({ userId: mig.user_id, householdId: mig.household_id });
    expect(await one(sql`select oidc_issuer, oidc_subject from users where id = ${mig.user_id}`)).toEqual({ oidc_issuer: ISS, oidc_subject: "s-a" });
    expect(await resolveIdentity(sql, who("s-a", "claim-a"), ISS)).toEqual(r);

    // Once claimed, another subject with the same username cannot claim it: they get a fresh user and household.
    const thief = await resolveIdentity(sql, who("s-thief", "claim-a"), ISS);
    expect(thief.userId).not.toBe(mig.user_id);
    expect(thief.householdId).not.toBe(mig.household_id);
    expect(await one(sql`select oidc_subject from users where id = ${mig.user_id}`)).toEqual({ oidc_subject: "s-a" });

    // A different issuer does not claim, even with the exact username.
    const migB = await owned("claim-b");
    const wrong = await resolveIdentity(sql, { ...who("s-b", "claim-b"), iss: "https://evil.example/" }, ISS);
    expect(wrong.userId).not.toBe(migB.user_id);
    expect(wrong.householdId).not.toBe(migB.household_id);
    expect(await legacy(sql, wrong)).not.toBe("claim-b");
    expect(await one(sql`select oidc_issuer from users where id = ${migB.user_id}`)).toEqual({ oidc_issuer: null });

    // Without a configured OIDC_ISSUER nothing is claimed.
    for (const unset of [undefined, "", "  "]) {
      const migC = await owned("claim-c");
      const r2 = await resolveIdentity(sql, who("s-c-" + String(unset), "claim-c"), unset);
      expect(r2.userId).not.toBe(migC.user_id);
      expect(await one(sql`select oidc_issuer from users where id = ${migC.user_id}`)).toEqual({ oidc_issuer: null });
    }

    // Exact match only: no case folding, no prefix, no trimming.
    const migCase = await owned("Claim-Case");
    for (const name of ["claim-case", "CLAIM-CASE", "Claim-Cas"]) {
      const r3 = await resolveIdentity(sql, who("s-case-" + name, name), ISS);
      expect(r3.userId).not.toBe(migCase.user_id);
    }
    expect(await one(sql`select oidc_issuer from users where id = ${migCase.user_id}`)).toEqual({ oidc_issuer: null });
    expect((await resolveIdentity(sql, who("s-case", "Claim-Case"), ISS)).userId).toBe(migCase.user_id);

    // One trailing slash of difference (either side) still claims; surrounding whitespace in the setting is ignored.
    const migD = await owned("claim-d");
    const r4 = await resolveIdentity(sql, { ...who("s-d", "claim-d"), iss: ISS.slice(0, -1) }, `  ${ISS}  `);
    expect(r4.userId).toBe(migD.user_id);
    const migE = await owned("claim-e");
    expect((await resolveIdentity(sql, who("s-e", "claim-e"), ISS.slice(0, -1))).userId).toBe(migE.user_id);

    // Nothing more lenient: other host, other scheme, other case, two slashes.
    const migF = await owned("claim-f");
    const logs: string[] = [];
    for (const [i, iss] of ["https://other.example/", "http://idp.example/", "https://IDP.example/", ISS + "/"].entries()) {
      const r5 = await resolveIdentity(sql, { ...who("s-f" + i, "claim-f"), iss }, ISS, (m) => logs.push(m));
      expect(r5.userId).not.toBe(migF.user_id);
    }
    expect(logs).toHaveLength(4); // one per distinct (username, issuer)
    // The same pair again, with a new subject, logs nothing more; the line names both issuers.
    await resolveIdentity(sql, { ...who("s-f-again", "claim-f"), iss: "https://other.example/" }, ISS, (m) => logs.push(m));
    expect(logs).toHaveLength(4);
    expect(logs[0]).toContain("https://other.example/");
    expect(logs[0]).toContain(ISS);
    // No unclaimed user with that name: nothing to warn about.
    await resolveIdentity(sql, { ...who("s-nobody", "nobody-here"), iss: "https://other.example/" }, ISS, (m) => logs.push(m));
    expect(logs).toHaveLength(4);
  } finally {
    await fresh.drop();
  }
});

dbTest("two concurrent first sign-ins claim a migrated user exactly once", async () => {
  const fresh = await migratedDb("race-a", "race-b");
  const { sql } = fresh;
  try {
    const mig = await one(sql`select u.id from users u where username = 'race-a'`);
    const rs = await Promise.all([resolveIdentity(sql, who("s-r1", "race-a"), ISS), resolveIdentity(sql, who("s-r2", "race-a"), ISS)]);
    expect(rs.filter((r) => r.userId === mig.id)).toHaveLength(1);
    expect(new Set(rs.map((r) => r.userId)).size).toBe(2);
    expect((await sql`select 1 from users where username = 'race-a' and oidc_subject is not null`).length).toBe(2);
    expect((await sql`select 1 from users where id = ${mig.id} and oidc_issuer = ${ISS}`).length).toBe(1);

    // The same subject arriving many times at once is one user, one household, one membership.
    const same = await Promise.all(Array.from({ length: 8 }, () => resolveIdentity(sql, who("s-same", "race-b"), ISS)));
    expect(new Set(same.map((r) => r.userId)).size).toBe(1);
    expect(new Set(same.map((r) => r.householdId)).size).toBe(1);
    expect((await sql`select 1 from users where oidc_subject = 's-same'`).length).toBe(1);
    expect((await sql`select 1 from memberships where user_id = ${same[0]!.userId}`).length).toBe(1);

    // A burst of new subjects with one fresh username: every one gets its own user and a distinct owner string.
    const burst = await Promise.all(Array.from({ length: 6 }, (_, i) => resolveIdentity(sql, who("s-burst-" + i, "burst"), ISS)));
    expect(new Set(burst.map((r) => r.userId)).size).toBe(6);
    expect(new Set(await Promise.all(burst.map((r) => legacy(sql, r)))).size).toBe(6);

    // The legacy header, first seen on several requests at once, still makes exactly one user.
    const legacyRes = await Promise.all(Array.from({ length: 6 }, () => resolveIdentity(sql, { username: "race-legacy" }, ISS)));
    expect(new Set(legacyRes.map((r) => r.userId)).size).toBe(1);
    expect(await legacy(sql, legacyRes[0]!)).toBe("race-legacy");
  } finally {
    await fresh.drop();
  }
});

integration("auth middleware", (db) => {
  const TOKEN = "internal-test-token";
  const call = async (headers: Record<string, string>) => {
    const { sql } = db();
    const app = new Hono<Env>();
    app.use("/v1/*", authMiddleware(sql, TOKEN, ISS));
    app.get("/v1/me", (c) => c.json({ userId: c.get("userId"), householdId: c.get("householdId") }));
    const res = await app.request("/v1/me", { headers });
    return { status: res.status, json: res.status === 200 ? ((await res.json()) as any) : undefined };
  };
  const auth = { authorization: `Bearer ${TOKEN}` };

  test("the internal token is required and identity headers alone are worth nothing", async () => {
    const h = { "x-finance-iss": ISS, "x-finance-sub": "s-mw", "x-finance-username": "mw" };
    expect((await call(h)).status).toBe(401);
    expect((await call({ authorization: "Bearer wrong", ...h })).status).toBe(401);
    expect((await call({ ...auth })).status).toBe(401);
    const { sql } = db();
    expect((await sql`select 1 from users where oidc_subject = 's-mw'`).length).toBe(0); // nothing was created for a refused request
  });

  test("OIDC headers set userId and householdId; encoded non-ASCII usernames work; the legacy header still resolves", async () => {
    const r = await call({ ...auth, "x-finance-iss": ISS, "x-finance-sub": "s-mw2", "x-finance-username": encodeURIComponent("müller"), "x-finance-name": encodeURIComponent("Anna Müller") });
    expect(r.status).toBe(200);
    expect(await legacy(db().sql, r.json)).toBe("müller");
    const again = await call({ ...auth, "x-finance-iss": ISS, "x-finance-sub": "s-mw2", "x-finance-username": "mu%CC%88ller" });
    expect(again.json).toEqual(r.json);
    const legacy1 = await call({ ...auth, "x-finance-user": "legacy-mw" });
    expect(legacy1.status).toBe(200);
    expect(await legacy(db().sql, legacy1.json)).toBe("legacy-mw");
    expect((await call({ ...auth, "x-finance-user": "legacy-mw" })).json).toEqual(legacy1.json);
  });

  test("malformed identities are 401: bad percent-encoding, control characters, too long, empty", async () => {
    const ok = { ...auth, "x-finance-iss": ISS, "x-finance-sub": "s-mw3" };
    for (const u of ["%E0%A4%A", "a%0Ab", "a%00", "", "%20", "a".repeat(256)]) expect({ u, s: (await call({ ...ok, "x-finance-username": u })).status }).toEqual({ u, s: 401 });
    expect((await call({ ...ok, "x-finance-sub": "", "x-finance-username": "x" })).status).toBe(401);
    expect((await call({ ...auth, "x-finance-user": "" })).status).toBe(401);
    expect((await call({ ...auth, "x-finance-username": "x" })).status).toBe(401);
    expect((await call({ ...ok, "x-finance-username": "a".repeat(255) })).status).toBe(200);
  });
});

const IBAN = "CH9300762011623852957";
const mapping: CsvMapping = {
  name: "Example Bank",
  account: "CH93 0076 2011 6238 5295 7",
  accountAnchor: { line: 0, column: 2 },
  delimiter: ";",
  skipLines: 2,
  openingBalance: { line: 0, column: 1 },
  closingBalance: { line: 1, column: 1 },
  columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" },
  dateFormat: "DD.MM.YYYY",
  number: { thousands: "'", decimal: "." },
  sign: "signed",
  order: "oldest-first",
};

integration("household_id on every insert path", (db) => {
  test("routes, ingest, the parse job and tokens write the household of the person", async () => {
    const { sql } = db();
    const me = await resolveIdentity(sql, who("s-dual", "dual"), ISS);
    const app = new Hono<Env>();
    app.use("*", async (c, next) => (c.set("userId", me.userId), c.set("householdId", me.householdId), inRequest(appOf(sql), c, next)));
    app.route("/v1", fileRoutes());
    app.route("/v1", tokenRoutes());
    app.route("/v1", money());
    app.route("/v1", csvRoutes());
    const req = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`/v1${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: (await res.json().catch(() => null)) as any };
    };

    // Routes: budgets, goals, csv mappings (settings), tokens.
    expect((await req("PUT", "/budgets/food.groceries", { limit: 10000 })).status).toBe(200);
    expect((await req("POST", "/goals", { name: "Ferien", target: 100000 })).status).toBe(200);
    expect((await req("PUT", "/csv-mappings", mapping)).status).toBe(200);
    const tok = (await req("POST", "/tokens", { name: "iPhone" })).json;

    // Ingest: a camt.053 file through the upload path, then the parse job (statement, account, bookings, parse).
    const camt = `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr><Stmt><Id>S</Id><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct><Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2025-01-01</Dt></Dt></Bal><Ntry><Amt Ccy="CHF">42.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2025-01-10</Dt></BookgDt><ValDt><Dt>2025-01-10</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Pizzeria Roma</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry><Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">957.25</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2025-01-31</Dt></Dt></Bal></Stmt></BkToCstmrStmt></Document>`;
    const [ing] = await ingest(sql, me, "jan.xml", new TextEncoder().encode(camt));
    expect(ing!.id).toBeTruthy();
    await parseFile(sql, ing!.id!);

    // Evidence: trades, fees and holdings from a fake document, on a file stored through the test helper.
    const evFile = await addFile(sql, "dual", "dep.pdf", "dep", "application/pdf", "evidence-dual");
    const trade = { kind: "buy", date: "2025-03-14", isin: "CH0000000001", name: "Muster Fonds", units: 10.5, price: 95.25, gross: 100000, commission: 150, tax: 20, total: -100170 };
    const doc = { kind: "evidence", doc: "dep", date: "2025-03-31", account: "DEPOT 1", fields: {}, trades: [trade], holdings: [{ date: "2025-03-31", isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units: 10.5, price: 96.5, value: 101325 }], boxes: [], checks: [{ name: "totals", ok: true, expected: 1, actual: 1 }], reconciled: true, txns: [] } as unknown as ParsedDoc;
    await parseFile(sql, evFile, async () => ({ pdf: { pages: [{ width: 1, height: 1 }], words: [{ page: 1, text: "x", x0: 0, y0: 0, x1: 1, y1: 1 }] }, ocr: false }), () => doc);

    // A rule (similar category) and a reimbursement, on bookings of the same household.
    const [acct] = await sql`select id from accounts where household_id = ${me.householdId}`;
    const [exp] = await sql`select id from transactions where household_id = ${me.householdId} limit 1`;
    expect((await req("POST", `/transactions/${exp!.id}/category`, { category: "food.restaurants", similar: true })).status).toBe(200);
    const [inc] = await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) select household_id, account_id, file_id, '2025-01-12', 1000, 'Rueckzahlung', 'dual-inc' from transactions where id = ${exp!.id} returning id`;
    expect((await req("POST", `/transactions/${exp!.id}/reimbursements`, { incomeId: inc!.id })).status).toBe(200);
    expect(acct).toBeDefined();

    // Every row written for this person carries their household (and none is left without one: NOT NULL).
    const tables = { files: 2, accounts: 1, statements: 1, transactions: 1, trades: 1, holdings: 1, fees: 1, rules: 1, budgets: 1, goals: 1, reimbursements: 1, settings: 1, ingest_tokens: 1, parses: 2 };
    for (const [t, min] of Object.entries(tables)) {
      const rows = await sql.unsafe(`select 1 from ${t} where household_id = $1`, [me.householdId]);
      expect({ t, n: rows.length >= min }).toEqual({ t, n: true });
      expect({ t, untagged: (await sql.unsafe(`select 1 from ${t} where household_id is null`)).length }).toEqual({ t, untagged: 0 });
    }
    // The queued jobs carry it too, and the token row carries user and household.
    const jobs = await sql`select household_id from jobs where payload->>'fileId' = ${ing!.id!} or payload->>'householdId' = ${me.householdId}`;
    expect(jobs.length).toBeGreaterThan(0);
    for (const j of jobs) expect(j.household_id).toBe(me.householdId);
    expect(await one(sql`select user_id, household_id from ingest_tokens where id = ${tok.id}`)).toEqual({ user_id: me.userId, household_id: me.householdId });

    // Ingest-token lookup returns user and household.
    expect(await sqlDeps(sql).find(hashToken(tok.token))).toEqual({ tokenId: tok.id, userId: me.userId, householdId: me.householdId });
  });

  test("a token is dead once its user is not a member of its household, or has no user", async () => {
    const { sql } = db();
    const me = await asOwner(sql, "old-token");
    const other = await asOwner(sql, "old-token-other");
    await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${me.householdId}, ${me.userId}, 'ok', 'tok-ok'), (${me.householdId}, ${other.userId}, 'stranger', 'tok-stranger'), (${me.householdId}, null, 'nobody', 'tok-nobody')`;
    expect(await sqlDeps(sql).find("tok-ok")).toEqual({ tokenId: expect.any(String), userId: me.userId, householdId: me.householdId });
    expect(await sqlDeps(sql).find("tok-stranger")).toBeUndefined();
    expect(await sqlDeps(sql).find("tok-nobody")).toBeUndefined();
  });
});

