import { withCtx, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, appOf, asOwner, freshDb, integration, ownerMiddleware, sqlDeps } from "./int-support";
import { accountRoutes } from "./routes/accounts";
import { householdRoutes } from "./routes/household";
import { hashToken } from "./routes/tokens";
import { fileRoutes } from "./routes/files";

// RFC 0001 stage 4: household management and private accounts, through the real routes and the
// definer functions of migration 010, as finance_app under row-level security. Synthetic data only.

const make = (sql: Sql) => {
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(sql));
  app.route("/v1", householdRoutes());
  app.route("/v1", accountRoutes());
  app.route("/v1", fileRoutes());
  return async (who: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
  };
};

let n = 0;
/** Unique person labels per test, so the shared database never mixes suites. */
const names = (...labels: string[]) => {
  const k = `t${n++}`;
  return labels.map((l) => `${l}-${k}`);
};

const members = async (sql: Sql, h: string) => (await sql`select u.username, m.role from memberships m join users u on u.id = m.user_id where m.household_id = ${h} order by u.username`).map((r) => ({ ...r }));
const exists = async (sql: Sql, h: string) => (await sql`select 1 from households where id = ${h}`).length === 1;

/** A household with an admin and members created through the sign-in path: `admin` signs in, the others are added by it. */
async function household(sql: Sql, call: ReturnType<typeof make>, admin: string, others: string[] = [], role: "member" | "admin" = "member") {
  const a = await asOwner(sql, admin);
  for (const o of others) {
    await asOwner(sql, o);
    const r = await call(admin, "POST", "/household/members", { username: o, role });
    expect(r.status).toBe(201);
  }
  return a;
}

integration("household management (migration 010, routes/household.ts, routes/accounts.ts)", (db) => {
  test("members: list, add by exact username (trimmed, NFC, case-sensitive), roles, and the errors with their codes", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann, bea, cleo, dan, ghost] = names("ann", "bea", "cleo", "dan", "ghost");
    const A = await asOwner(sql, ann);
    const beaId = (await asOwner(sql, bea)).userId;
    const beaOld = (await asOwner(sql, bea)).householdId;
    await asOwner(sql, cleo);
    await asOwner(sql, dan);

    const g = await call(ann, "GET", "/household");
    expect(g.status).toBe(200);
    expect(g.json).toEqual({ id: A.householdId, name: ann, role: "admin", members: [{ userId: A.userId, username: ann, displayName: null, role: "admin", isMe: true }], inference: { enabled: false, mine: false, provider: null } });

    // Unknown user: 404, and case matters.
    expect(await call(ann, "POST", "/household/members", { username: ghost })).toMatchObject({ status: 404, json: { code: "unknown_user", error: "no such user" } });
    expect(await call(ann, "POST", "/household/members", { username: bea.toUpperCase() })).toMatchObject({ status: 404, json: { code: "unknown_user" } });
    // Bad input: 400.
    for (const body of [undefined, {}, { username: 5 }, { username: "  " }, { username: bea, role: "owner" }, { username: "x".repeat(300) }]) {
      expect(await call(ann, "POST", "/household/members", body)).toMatchObject({ status: 400, json: { code: "invalid" } });
    }
    // bea has an EMPTY household of her own and is its only member: she moves, and that household goes.
    const added = await call(ann, "POST", "/household/members", { username: `  ${bea}\n` });
    expect(added.status).toBe(201);
    expect(added.json).toEqual({ member: { userId: beaId, username: bea, displayName: null, role: "member", isMe: false } });
    expect(await exists(sql, beaOld)).toBe(false);
    expect(await members(sql, A.householdId)).toEqual([{ username: ann, role: "admin" }, { username: bea, role: "member" }].sort((x, y) => x.username.localeCompare(y.username)));
    // Already a member: 409. Nothing changes.
    expect(await call(ann, "POST", "/household/members", { username: bea })).toMatchObject({ status: 409, json: { code: "already_member" } });
    // bea sees the same household, as a member, and isMe marks her.
    const gb = await call(bea, "GET", "/household");
    expect(gb.json.id).toBe(A.householdId);
    expect(gb.json.role).toBe("member");
    expect(gb.json.members.filter((m: any) => m.isMe).map((m: any) => m.username)).toEqual([bea]);

    // As admin; display names come from the identity row.
    await sql`update users set display_name = 'Muster Dan' where username = ${dan}`;
    const d = await call(ann, "POST", "/household/members", { username: dan, role: "admin" });
    expect(d.json.member).toMatchObject({ username: dan, displayName: "Muster Dan", role: "admin" });

    // A user whose household has data is refused and nothing changes.
    const cleoH = (await asOwner(sql, cleo)).householdId;
    await addFile(sql, cleo, "konto.pdf", "statement", "application/pdf", `data-${cleo}`);
    expect(await call(ann, "POST", "/household/members", { username: cleo })).toMatchObject({ status: 409, json: { code: "other_household", error: "user belongs to another household" } });
    expect(await members(sql, cleoH)).toEqual([{ username: cleo, role: "admin" }]);
    expect((await members(sql, A.householdId)).map((m) => m.username)).not.toContain(cleo);
  });

  test("NFC: a decomposed username finds the stored composed one", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann] = names("ann");
    await asOwner(sql, ann);
    const composed = `josé-${n++}`;
    await asOwner(sql, composed);
    const r = await call(ann, "POST", "/household/members", { username: composed.normalize("NFD") });
    expect(r.status).toBe(201);
    expect(r.json.member.username).toBe(composed);
  });

  test("a user whose old household has other members, or any content, is not moved; two users of one name are ambiguous", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann, bob, eve, tokenUser, twin] = names("ann", "bob", "eve", "tok", "twin");
    await asOwner(sql, ann);
    // eve's household has bob in it too.
    await household(sql, call, eve, [bob]);
    expect(await call(ann, "POST", "/household/members", { username: bob })).toMatchObject({ status: 409, json: { code: "other_household" } });
    // Only a token makes a household non-empty.
    const t = await asOwner(sql, tokenUser);
    await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${t.householdId}, ${t.userId}, 'iPhone', ${hashToken("m-" + tokenUser)})`;
    expect(await call(ann, "POST", "/household/members", { username: tokenUser })).toMatchObject({ status: 409, json: { code: "other_household" } });
    expect(await exists(sql, t.householdId)).toBe(true);
    // Two users with one username (an IdP rename): refuse rather than guess.
    await sql`insert into users (username) values (${twin}), (${twin})`;
    expect(await call(ann, "POST", "/household/members", { username: twin })).toMatchObject({ status: 409, json: { code: "ambiguous_user" } });
  });

  test("a member cannot add, remove, promote or make an account private; the admin check lives in the function", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann, bea, cleo] = names("ann", "bea", "cleo");
    const A = await household(sql, call, ann, [bea]);
    const beaId = (await asOwner(sql, bea)).userId;
    await asOwner(sql, cleo);
    expect(await call(bea, "POST", "/household/members", { username: cleo })).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect(await call(bea, "PATCH", `/household/members/${beaId}`, { role: "admin" })).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect(await call(bea, "DELETE", `/household/members/${A.userId}`)).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect(await members(sql, A.householdId)).toEqual([{ username: ann, role: "admin" }, { username: bea, role: "member" }].sort((x, y) => x.username.localeCompare(y.username)));
    const [acct] = await sql`insert into accounts (household_id, kind, number) values (${A.householdId}, 'account', ${"CH-" + ann}) returning id`;
    expect(await call(bea, "PATCH", `/accounts/${acct!.id}/privacy`, { private: true })).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect((await sql`select private_to from accounts where id = ${acct!.id}`)[0]!.private_to).toBeNull();
    // The functions refuse a caller who is no member of the context's household, and a context with no household or user.
    const app = appOf(sql);
    const foreign = (await asOwner(sql, `outsider-${n++}`)).householdId;
    const mismatched = { householdId: foreign, userId: A.userId };
    for (const q of [
      (tx: any) => tx`select * from list_household_members()`,
      (tx: any) => tx`select * from add_household_member(${cleo}, 'member')`,
      (tx: any) => tx`select remove_household_member(${beaId})`,
      (tx: any) => tx`select * from set_household_member_role(${beaId}, 'admin')`,
      (tx: any) => tx`select * from files_private_to_only(${[crypto.randomUUID()]}::uuid[], ${A.userId})`,
    ]) {
      expect(await withCtx(app, mismatched, (tx) => q(tx)).then(() => "ok", (e: { code?: string }) => e.code)).toBe("FH403");
      expect(await app.begin((tx) => q(tx)).then(() => "ok", (e: { code?: string }) => e.code)).toBe("FH403");
    }
    expect(await members(sql, A.householdId)).toHaveLength(2);
  });

  test("the last admin cannot be removed or demoted; promote then demote; self-leave", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann, bea] = names("ann", "bea");
    const A = await household(sql, call, ann, [bea]);
    const beaId = (await asOwner(sql, bea)).userId;
    expect(await call(ann, "DELETE", `/household/members/${A.userId}`)).toMatchObject({ status: 409, json: { code: "last_admin" } });
    expect(await call(ann, "PATCH", `/household/members/${A.userId}`, { role: "member" })).toMatchObject({ status: 409, json: { code: "last_admin" } });
    expect(await call(ann, "PATCH", `/household/members/${beaId}`, { role: "boss" })).toMatchObject({ status: 400, json: { code: "invalid" } });
    expect(await call(ann, "PATCH", `/household/members/${beaId}`, { role: "admin" })).toMatchObject({ status: 200, json: { member: { userId: beaId, role: "admin" } } });
    expect(await call(bea, "PATCH", `/household/members/${A.userId}`, { role: "member" })).toMatchObject({ status: 200, json: { member: { role: "member" } } });
    // Now ann is a member: she may leave; bea (last admin) may not.
    expect(await call(bea, "DELETE", `/household/members/${beaId}`)).toMatchObject({ status: 409, json: { code: "last_admin" } });
    expect((await call(ann, "DELETE", `/household/members/${A.userId}`)).status).toBe(204);
    expect(await members(sql, A.householdId)).toEqual([{ username: bea, role: "admin" }]);
    // Unknown or malformed member ids: 404 without echo.
    for (const id of [crypto.randomUUID(), "not-a-uuid"]) {
      for (const [m, b] of [["PATCH", { role: "member" }], ["DELETE", undefined]] as const) {
        const r = await call(bea, m, `/household/members/${id}`, b);
        expect(r).toMatchObject({ status: 404, json: { code: "not_found" } });
        expect(r.text).not.toContain(id);
      }
    }
  });

  test("two concurrent removals or demotions keep at least one admin", async () => {
    const { sql } = db();
    const call = make(sql);
    for (const mode of ["remove", "demote", "remove-self"] as const) {
      const [ann, bea] = names("ann", "bea");
      const A = await household(sql, call, ann, [bea], "admin");
      const B = await asOwner(sql, bea);
      const res = await Promise.all(
        mode === "remove"
          ? [call(ann, "DELETE", `/household/members/${B.userId}`), call(bea, "DELETE", `/household/members/${A.userId}`)]
          : mode === "demote"
            ? [call(ann, "PATCH", `/household/members/${B.userId}`, { role: "member" }), call(bea, "PATCH", `/household/members/${A.userId}`, { role: "member" })]
            : [call(ann, "DELETE", `/household/members/${A.userId}`), call(bea, "DELETE", `/household/members/${B.userId}`)],
      );
      const admins = (await sql`select count(*)::int n from memberships where household_id = ${A.householdId} and role = 'admin'`)[0]!.n;
      expect({ mode, admins: admins >= 1, statuses: res.map((r) => r.status).sort() }).toMatchObject({ admins: true });
      expect(res.filter((r) => r.status >= 500)).toEqual([]);
    }
  });

  test("removing a member: tokens die and stay dead, private rows stay private and unreadable, nothing is deleted", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann, bea] = names("ann", "bea");
    const A = await household(sql, call, ann, [bea]);
    const B = await asOwner(sql, bea);
    await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${A.householdId}, ${B.userId}, 'iPhone', ${hashToken("tok-" + bea)})`;
    const deps = sqlDeps(sql);
    expect((await deps.find(hashToken("tok-" + bea)))?.userId).toBe(B.userId);
    const [acct] = await sql`insert into accounts (household_id, private_to, kind, number) values (${A.householdId}, ${B.userId}, 'account', ${"CH-" + bea}) returning id`;
    const file = await addFile(sql, bea, "x.pdf", "statement", "application/pdf", `priv-${bea}`); // bea's own (legacy) household; move the file in:
    await sql`update files set household_id = ${A.householdId}, private_to = ${B.userId} where id = ${file}`;
    expect((await call(ann, "GET", "/accounts")).json.accounts.map((a: any) => a.id)).not.toContain(acct!.id);

    expect((await call(ann, "DELETE", `/household/members/${B.userId}`)).status).toBe(204);
    expect(await deps.find(hashToken("tok-" + bea))).toBeUndefined();
    expect((await sql`select revoked_at is not null r from ingest_tokens where token_hash = ${hashToken("tok-" + bea)}`)[0]!.r).toBe(true);
    expect((await sql`select private_to from accounts where id = ${acct!.id}`)[0]!.private_to).toBe(B.userId);
    expect((await sql`select private_to, household_id from files where id = ${file}`)[0]).toMatchObject({ private_to: B.userId, household_id: A.householdId });
    expect((await call(ann, "GET", "/accounts")).json.accounts.map((a: any) => a.id)).not.toContain(acct!.id);
    expect((await call(ann, "GET", "/files")).json.files.map((f: any) => f.id)).not.toContain(file);
    // Added back: the old token stays revoked, the private rows are hers again.
    const gone = await asOwner(sql, bea); // a new household of her own, empty
    expect(gone.householdId).not.toBe(A.householdId);
    expect((await call(ann, "POST", "/household/members", { username: bea })).status).toBe(201);
    expect(await deps.find(hashToken("tok-" + bea))).toBeUndefined();
    expect((await call(bea, "GET", "/accounts")).json.accounts.map((a: any) => a.id)).toContain(acct!.id);
  });

  test("leaving: the next request resolves to a new empty household with the user as admin; the old one is untouched; concurrent first requests make one", async () => {
    const { sql } = db();
    const call = make(sql);
    const [ann, bea] = names("ann", "bea");
    const A = await household(sql, call, ann, [bea]);
    const B = await asOwner(sql, bea);
    await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${A.householdId}, ${B.userId}, 'iPhone', ${hashToken("leave-" + bea)})`;
    await sql`insert into accounts (household_id, private_to, kind, number) values (${A.householdId}, ${B.userId}, 'account', ${"CH-p-" + bea})`;
    const before = await sql`select (select count(*)::int from files where household_id = ${A.householdId}) f, (select count(*)::int from accounts where household_id = ${A.householdId}) a`;
    expect((await call(bea, "DELETE", `/household/members/${B.userId}`)).status).toBe(204);
    expect(await sql`select 1 from memberships where user_id = ${B.userId}`).toHaveLength(0);

    // Two concurrent requests from the person with no membership: exactly one new household.
    const [r1, r2] = await Promise.all([call(bea, "GET", "/household"), call(bea, "GET", "/household")]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(r1.json.id).toBe(r2.json.id);
    expect(r1.json.id).not.toBe(A.householdId);
    expect(r1.json).toMatchObject({ role: "admin", name: bea, members: [{ userId: B.userId, username: bea, role: "admin", isMe: true }] });
    expect(await sql`select 1 from memberships where user_id = ${B.userId}`).toHaveLength(1);
    expect((await sql`select count(*)::int n from files where household_id = ${r1.json.id}`)[0]!.n).toBe(0);
    // The old household and its data are untouched; ann still sees her household; the token is dead.
    expect(await sql`select (select count(*)::int from files where household_id = ${A.householdId}) f, (select count(*)::int from accounts where household_id = ${A.householdId}) a`).toEqual(before);
    expect(await members(sql, A.householdId)).toEqual([{ username: ann, role: "admin" }]);
    expect((await call(ann, "GET", "/accounts")).json.accounts).toEqual([]); // her private account is hers alone, not ann's to read
    expect(await sqlDeps(sql).find(hashToken("leave-" + bea))).toBeUndefined();
  });

  /** A household with files and accounts for the privacy tests. */
  async function world(sql: Sql, call: ReturnType<typeof make>) {
    const [ann, bea, cleo] = names("ann", "bea", "cleo");
    const A = await household(sql, call, ann, [bea, cleo]);
    const U = { ann: A.userId, bea: (await asOwner(sql, bea)).userId, cleo: (await asOwner(sql, cleo)).userId };
    const h = A.householdId;
    const file = async (name: string) => (await sql`insert into files (household_id, uploaded_by, sha256, name, mime, size, kind) values (${h}, ${U.ann}, ${name + ann}, ${name + ".pdf"}, 'application/pdf', 1, 'statement') returning id`)[0]!.id as string;
    const acct = async (number: string) => (await sql`insert into accounts (household_id, kind, number) values (${h}, 'account', ${number + ann}) returning id`)[0]!.id as string;
    const F = { camt: await file("camt"), solo: await file("solo"), other: await file("other") };
    const X = await acct("X");
    const Y = await acct("Y");
    const Z = await acct("Z");
    let k = 0;
    const feed = async (a: string, f: string, count: number) => {
      await sql`insert into statements (household_id, account_id, file_id, opening, closing, reconciled) values (${h}, ${a}, ${f}, 0, 100, true)`;
      for (let i = 0; i < count; i++) await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h}, ${a}, ${f}, '2025-01-01', -100, 'Pizzeria Roma', ${`k${ann}${k++}`})`;
    };
    await feed(X, F.camt, 2);
    await feed(Y, F.camt, 3); // the camt file feeds two accounts
    await feed(X, F.solo, 1);
    await feed(Z, F.other, 4);
    for (const f of Object.values(F)) {
      await sql`insert into trades (household_id, file_id, kind, trade_date, gross, total, dedupe_key) values (${h}, ${f}, 'buy', '2025-01-03', 1, 1, ${"tr" + f})`;
      await sql`insert into holdings (household_id, file_id, as_of, isin, name, currency, units, price, value) values (${h}, ${f}, '2025-01-31', ${"CH" + f.slice(0, 10)}, 'Muster Fonds', 'CHF', 1, 1, 1)`;
      await sql`insert into fees (household_id, file_id, kind, fee_date, amount, dedupe_key) values (${h}, ${f}, 'custody', '2025-01-31', 5, ${"fee" + f})`;
    }
    /** Every row's private_to, by table and name, in a stable order. */
    const state = async () => {
      const out: Record<string, unknown> = {};
      out.accounts = (await sql`select number, private_to from accounts where household_id = ${h} order by number`).map((r) => `${(r.number as string).slice(0, 1)}:${r.private_to ?? "-"}`);
      out.files = (await sql`select name, private_to from files where household_id = ${h} order by name`).map((r) => `${r.name}:${r.private_to ?? "-"}`);
      for (const t of ["statements", "transactions", "trades", "holdings", "fees"]) {
        out[t] = (await sql`select ${sql(t)}.* from ${sql(t)} where household_id = ${h}`)
          .map((r) => `${(r.account_id as string | undefined) ?? ""}|${r.file_id}|${r.private_to ?? "-"}`)
          .sort();
      }
      return out;
    };
    return { ann, bea, cleo, h, U, F, X, Y, Z, state };
  }

  test("privacy toggle: moves exactly the account, its rows and the files that feed only private accounts; making shared restores", async () => {
    const { sql } = db();
    const call = make(sql);
    const w = await world(sql, call);
    const start = await w.state();
    const privateOf = async (t: string, where: Sql extends never ? never : string, id: string) => (await sql.unsafe(`select private_to from ${t} where ${where} = $1`, [id])).map((r) => r.private_to);

    // GET /accounts: flags and counts for the admin.
    const list = await call(w.ann, "GET", "/accounts");
    expect(list.json.accounts.map((a: any) => [a.number.slice(0, 1), a.private, a.mine, a.canMakePrivate, a.canMakeShared, a.transactionCount])).toEqual([["X", false, false, true, false, 3], ["Y", false, false, true, false, 3], ["Z", false, false, true, false, 4]]);
    expect((await call(w.bea, "GET", "/accounts")).json.accounts.every((a: any) => !a.canMakePrivate && !a.canMakeShared)).toBe(true);

    // X private: the camt file also feeds shared Y, so it stays shared; solo (X only) goes private; Z and its file untouched.
    const r = await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: true });
    expect(r.status).toBe(200);
    expect(r.json.account).toMatchObject({ id: w.X, private: true, mine: true, canMakePrivate: false, canMakeShared: true, transactionCount: 3 });
    expect(await privateOf("accounts", "id", w.X)).toEqual([w.U.ann]);
    expect(await privateOf("statements", "account_id", w.X)).toEqual([w.U.ann, w.U.ann]);
    expect(await privateOf("transactions", "account_id", w.X)).toEqual([w.U.ann, w.U.ann, w.U.ann]);
    expect(await privateOf("files", "id", w.F.solo)).toEqual([w.U.ann]);
    expect(await privateOf("files", "id", w.F.camt)).toEqual([null]);
    for (const t of ["trades", "holdings", "fees"]) {
      expect(await privateOf(t, "file_id", w.F.solo)).toEqual([w.U.ann]);
      expect(await privateOf(t, "file_id", w.F.camt)).toEqual([null]);
      expect(await privateOf(t, "file_id", w.F.other)).toEqual([null]);
    }
    expect(await privateOf("transactions", "account_id", w.Y)).toEqual([null, null, null]); // the camt file's rows of the other account
    expect(await privateOf("transactions", "account_id", w.Z)).toEqual([null, null, null, null]);
    // bea sees neither the account, its rows, nor the private file; and cannot touch it.
    expect((await call(w.bea, "GET", "/accounts")).json.accounts.map((a: any) => a.number.slice(0, 1))).toEqual(["Y", "Z"]);
    expect((await call(w.bea, "GET", "/files")).json.files.map((f: any) => f.name)).not.toContain("solo.pdf");
    expect((await call(w.ann, "GET", `/files`)).json.files.find((f: any) => f.name === "solo.pdf").private).toBe(true);
    for (const body of [{ private: false }, { private: true }]) expect(await call(w.bea, "PATCH", `/accounts/${w.X}/privacy`, body)).toMatchObject({ status: 404, json: { code: "not_found" } });
    // No change: 409.
    expect(await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: true })).toMatchObject({ status: 409, json: { code: "no_change" } });
    expect(await call(w.ann, "PATCH", `/accounts/${w.Z}/privacy`, { private: false })).toMatchObject({ status: 409, json: { code: "no_change" } });
    expect(await call(w.ann, "PATCH", `/accounts/${w.Z}/privacy`, { private: "yes" })).toMatchObject({ status: 400, json: { code: "invalid" } });

    // Y private as well: now the camt file feeds only accounts private to ann, and becomes private.
    expect((await call(w.ann, "PATCH", `/accounts/${w.Y}/privacy`, { private: true })).status).toBe(200);
    expect(await privateOf("files", "id", w.F.camt)).toEqual([w.U.ann]);
    for (const t of ["trades", "holdings", "fees"]) expect(await privateOf(t, "file_id", w.F.camt)).toEqual([w.U.ann]);
    expect(await privateOf("files", "id", w.F.other)).toEqual([null]);
    expect((await call(w.bea, "GET", `/files/${w.F.camt}`)).status).toBe(404);

    // X shared again: the camt file still feeds private Y, so it stays private; solo feeds no private account: shared. Y's rows stay private.
    const back = await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: false });
    expect(back.json.account).toMatchObject({ private: false, mine: false, canMakePrivate: true, canMakeShared: false });
    expect(await privateOf("files", "id", w.F.camt)).toEqual([w.U.ann]);
    expect(await privateOf("files", "id", w.F.solo)).toEqual([null]);
    expect(await privateOf("transactions", "account_id", w.Y)).toEqual([w.U.ann, w.U.ann, w.U.ann]);
    expect(await privateOf("transactions", "account_id", w.X)).toEqual([null, null, null]);
    for (const t of ["trades", "holdings", "fees"]) {
      expect(await privateOf(t, "file_id", w.F.camt)).toEqual([w.U.ann]);
      expect(await privateOf(t, "file_id", w.F.solo)).toEqual([null]);
    }
    expect((await call(w.bea, "GET", `/files/${w.F.camt}`)).status).toBe(404);
    // Y shared: everything is back to the start.
    expect((await call(w.ann, "PATCH", `/accounts/${w.Y}/privacy`, { private: false })).status).toBe(200);
    expect(await w.state()).toEqual(start);
  });

  test("unsharing one of two private accounts keeps the file private until the last one is shared", async () => {
    const { sql } = db();
    const call = make(sql);
    const w = await world(sql, call);
    const priv = async (t: string) => (await sql.unsafe(`select private_to from ${t} where file_id = $1`, [w.F.camt])).map((r) => r.private_to);
    const fileOwner = async () => (await sql`select private_to from files where id = ${w.F.camt}`)[0]!.private_to;
    for (const a of [w.X, w.Y]) expect((await call(w.ann, "PATCH", `/accounts/${a}/privacy`, { private: true })).status).toBe(200);
    expect(await fileOwner()).toBe(w.U.ann);
    expect((await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: false })).status).toBe(200);
    expect(await fileOwner()).toBe(w.U.ann); // Y is still private
    for (const t of ["trades", "holdings", "fees"]) expect(await priv(t)).toEqual([w.U.ann]);
    expect((await call(w.bea, "GET", `/files/${w.F.camt}`)).status).toBe(404);
    expect((await call(w.ann, "PATCH", `/accounts/${w.Y}/privacy`, { private: false })).status).toBe(200);
    expect(await fileOwner()).toBeNull();
    for (const t of ["trades", "holdings", "fees"]) expect(await priv(t)).toEqual([null]);
  });

  test("a file feeding private accounts of two admins is not changed by one admin's unshare", async () => {
    const { sql } = db();
    const call = make(sql);
    const w = await world(sql, call);
    expect((await call(w.ann, "PATCH", `/household/members/${w.U.bea}`, { role: "admin" })).status).toBe(200);
    expect((await call(w.bea, "PATCH", `/accounts/${w.Y}/privacy`, { private: true })).status).toBe(200);
    expect((await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: true })).status).toBe(200);
    const fileOwner = async () => (await sql`select private_to from files where id = ${w.F.camt}`)[0]!.private_to;
    expect(await fileOwner()).toBeNull(); // accounts of two owners: shared
    expect((await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: false })).status).toBe(200);
    expect(await fileOwner()).toBeNull();
    expect((await sql`select private_to from accounts where id = ${w.Y}`)[0]!.private_to).toBe(w.U.bea);
    for (const t of ["trades", "holdings", "fees"]) expect((await sql.unsafe(`select private_to from ${t} where file_id = $1`, [w.F.camt])).map((r) => r.private_to)).toEqual([null]);
  });

  test("a file that also feeds another admin's private account is not made private by the first admin", async () => {
    const { sql } = db();
    const call = make(sql);
    const w = await world(sql, call);
    expect((await call(w.ann, "PATCH", `/household/members/${w.U.bea}`, { role: "admin" })).status).toBe(200);
    expect((await call(w.ann, "PATCH", `/accounts/${w.X}/privacy`, { private: true })).status).toBe(200);
    // bea cannot see X, only Y: Y private to bea. The camt file feeds X (ann's) and Y (bea's): it must stay shared.
    expect((await call(w.bea, "PATCH", `/accounts/${w.Y}/privacy`, { private: true })).status).toBe(200);
    expect((await sql`select private_to from files where id = ${w.F.camt}`)[0]!.private_to).toBeNull();
    expect((await sql`select private_to from accounts where id = ${w.Y}`)[0]!.private_to).toBe(w.U.bea);
    // Neither can make the other's account shared.
    expect(await call(w.ann, "PATCH", `/accounts/${w.Y}/privacy`, { private: false })).toMatchObject({ status: 404, json: { code: "not_found" } });
    expect(await call(w.bea, "PATCH", `/accounts/${w.X}/privacy`, { private: false })).toMatchObject({ status: 404 });
  });

  test("a second household sees and affects none of it, and error bodies echo no foreign ids or names", async () => {
    const { sql } = db();
    const call = make(sql);
    const w = await world(sql, call);
    const [mallory] = names("mallory");
    const M = await asOwner(sql, mallory);
    const before = await w.state();
    const members0 = await members(sql, w.h);
    const probes: [string, string, unknown?][] = [
      ["PATCH", `/accounts/${w.X}/privacy`, { private: true }],
      ["PATCH", `/accounts/${w.X}/privacy`, { private: false }],
      ["PATCH", `/household/members/${w.U.bea}`, { role: "admin" }],
      ["DELETE", `/household/members/${w.U.bea}`],
      ["DELETE", `/household/members/${w.U.ann}`],
      ["POST", "/household/members", { username: w.bea }],
      ["POST", "/household/members", { username: w.ann }],
    ];
    for (const [m, p, b] of probes) {
      const r = await call(mallory, m, p, b);
      expect({ p, m, status: r.status >= 400 }).toEqual({ p, m, status: true });
      for (const secret of [w.X, w.U.ann, w.U.bea, w.h, w.ann, w.bea, w.cleo]) expect(r.text).not.toContain(secret);
      expect(r.json).toEqual({ error: expect.any(String), code: expect.any(String) });
    }
    expect((await call(mallory, "GET", "/accounts")).json.accounts).toEqual([]);
    expect((await call(mallory, "GET", "/household")).json.members.map((x: any) => x.userId)).toEqual([M.userId]);
    expect(await w.state()).toEqual(before);
    expect(await members(sql, w.h)).toEqual(members0);
    // Member-level probes inside the household echo nothing foreign either.
    const r = await call(w.bea, "PATCH", `/household/members/${w.U.cleo}`, { role: "admin" });
    expect(r).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect(r.text).not.toContain(w.cleo);
  });

  test("the household functions are not executable by PUBLIC and take no household argument", async () => {
    const { sql } = db();
    const fns = await sql`select p.proname, p.pronargs, pg_get_function_arguments(p.oid) args, has_function_privilege('public', p.oid, 'execute') pub, has_function_privilege('finance_app', p.oid, 'execute') app
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (${["list_household_members", "add_household_member", "remove_household_member", "set_household_member_role", "files_private_to_only"]}) order by 1`;
    expect(fns).toHaveLength(5);
    for (const f of fns) {
      expect({ f: f.proname, pub: f.pub, app: f.app }).toEqual({ f: f.proname, pub: false, app: true });
      expect(f.args).not.toMatch(/household/);
    }
    // A role that is neither finance_app nor the owner cannot call them.
    await sql`drop role if exists hh_probe`;
    await sql`create role hh_probe login password 'probe-only'`;
    try {
      const u = new URL(db().url);
      u.username = "hh_probe";
      u.password = "probe-only";
      const { connect } = await import("@finance/core");
      const probe = connect(u.toString());
      try {
        expect(await probe`select * from list_household_members()`.then(() => "ok", (e: { code?: string }) => e.code)).toBe("42501");
      } finally {
        await probe.end({ timeout: 5 });
      }
    } finally {
      await sql`drop role hh_probe`;
    }
  });

  test("mutation check: without the admin check inside add_household_member a member can add (the test above would catch it)", { timeout: 120_000 }, async () => {
    const probe = async (d: Awaited<ReturnType<typeof freshDb>>) => {
      const call = make(d.sql);
      const [ann, bea, cleo] = names("ann", "bea", "cleo");
      await household(d.sql, call, ann, [bea]);
      await asOwner(d.sql, cleo);
      return (await call(bea, "POST", "/household/members", { username: cleo })).status;
    };
    const copy = await freshDb();
    try {
      expect(await probe(copy)).toBe(403);
      const [{ def }] = await copy.owner`select pg_get_functiondef('public.add_household_member(text, text)'::regprocedure) as def`;
      const weakened = (def as string).replace("and m.user_id = me and m.role = 'admin')", "and m.user_id = me)");
      expect(weakened).not.toBe(def);
      await copy.owner.unsafe(weakened);
      expect(await probe(copy)).toBe(201);
    } finally {
      await copy.drop();
    }
  });
});
