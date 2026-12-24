import "./int-env";
import { CATEGORIES, connect, migrate, withCtx, type Scoped, type Sql } from "@finance/core";
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, setDefaultTimeout, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import { categoriseHousehold as categoriseHouseholdIn, seedCategories } from "./categorise-job";
import { loadMappings as loadMappingsIn, matchOnUpload as matchOnUploadIn } from "./csv-job";
import { authMiddleware as authMiddlewareIn, resolveIdentity as resolveIdentityIn, type Env, type Identity } from "./identity";
import { ingest as ingestIn } from "./ingest";
import { parseFile as parseFileIn } from "./parse-job";
import { inRequest } from "./request";
import { sqlDeps as sqlDepsIn } from "./routes/tokens";
import { blobs } from "./store";
import { workerRun, type Ctx } from "./scope";

/**
 * The server's database tests need a Postgres: they run when DATABASE_URL is set (a superuser, which
 * only creates databases and roles and seeds and inspects rows) and are reported as skipped otherwise.
 *
 * The code under test connects as `finance_app`, the role production uses, so row-level security
 * applies for real: the schema is migrated by `finance_owner`, and every route, job and identity
 * call below goes through the app pool. `Db.sql` is the superuser connection, for seeding and for
 * asserting what is in the tables whatever the policies say.
 */
export const DATABASE_URL = process.env.DATABASE_URL;
export const SKIP_REASON = "SKIPPED: DATABASE_URL is not set, so the Postgres integration tests did not run (see docs/architecture.md, Integration tests)";

/**
 * Register a suite when a database is available. Without one it registers a single skipped test that
 * says why, so `bun run test` stays green but never looks like it covered the SQL. CI sets
 * REQUIRE_DATABASE=1, which turns a missing database into a failure instead of a skip.
 */
export function integration(name: string, body: (db: () => Db) => void, opts: { migrate?: boolean } = {}) {
  if (!DATABASE_URL) {
    if (process.env.REQUIRE_DATABASE) test(`${name}: DATABASE_URL must be set (REQUIRE_DATABASE)`, () => { throw new Error("DATABASE_URL is not set"); });
    else {
      console.warn(`${name}: ${SKIP_REASON}`);
      test.skip(`${name}. ${SKIP_REASON}`, () => {});
    }
    return;
  }
  // The one timeout of the database tests, for hooks and tests alike. Creating and dropping a
  // database waits on the disk, which takes far more than bun's 5 s on a loaded host.
  setDefaultTimeout(120_000);
  let db: Db;
  beforeAll(async () => { db = await freshDb(opts); });
  afterAll(async () => { await db?.drop(); });
  body(() => db);
}

export interface Db {
  /** The superuser: seeding and assertions. Bypasses row-level security. Never what the code under test gets. */
  sql: Sql;
  /** finance_app, as production connects: bound by row-level security. */
  app: Sql;
  /** finance_owner, which migrated the schema (bound by FORCE). */
  owner: Sql;
  /** Connection strings of this database for each role. */
  url: string;
  appUrl: string;
  ownerUrl: string;
  name: string;
  drop(): Promise<void>;
}

/** The finance_app pool that belongs to a superuser connection of `freshDb`. */
const appPools = new WeakMap<Sql, Sql>();
export const appOf = (sql: Sql): Sql => {
  const app = appPools.get(sql);
  if (!app) throw new Error("not a connection from freshDb()");
  return app;
};

// Throwaway passwords of the throwaway roles, fresh per process (never a real credential).
const PASSWORDS = { finance_owner: crypto.randomUUID().replaceAll("-", ""), finance_app: crypto.randomUUID().replaceAll("-", "") };

/** Create the two roles once per cluster when missing (an operator does this in production), with this process's passwords. */
export async function ensureRoles(admin: Sql) {
  await admin.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(424243)`;
    for (const role of ["finance_owner", "finance_app"] as const) {
      const [r] = await tx`select 1 as x from pg_roles where rolname = ${role}`;
      await tx.unsafe(`${r ? "alter" : "create"} role ${role} login nosuperuser nobypassrls nocreatedb nocreaterole password '${PASSWORDS[role]}'`);
    }
  });
}

/** The URL of a database for one of the test roles (throwaway password). */
export const urlAs = (base: string, role: keyof typeof PASSWORDS) => {
  const u = new URL(base);
  u.username = role;
  u.password = PASSWORDS[role];
  return u.toString();
};

/** What the init script revokes: no temp tables for the application, no objects in the schema for PUBLIC, no large objects. */
export const HARDENING = (db: string) => `
  revoke temporary on database ${db} from public;
  revoke create on schema public from public;
  revoke execute on function lo_creat(integer), lo_create(oid), lo_import(text), lo_import(text, oid) from public;`;

const DIR = new URL("../../core/src/db/migrations/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

/**
 * A migrated and seeded database that `freshDb` copies, so migrations and seed run once and not once
 * per suite. Named after what goes into it and kept on the (throwaway) server for the next run; a
 * changed migration or category list gives a new one.
 */
let template: Promise<string> | undefined;
async function buildTemplate(admin: Sql): Promise<string> {
  const content = JSON.stringify([CATEGORIES, files.map((f) => [f, readFileSync(new URL(f, DIR), "utf8")])]);
  const name = `finance_int_template_${new Bun.CryptoHasher("sha256").update(content).digest("hex").slice(0, 16)}`;
  await admin.begin(async (lock) => {
    await lock`select pg_advisory_xact_lock(424244)`;
    if ((await lock`select 1 from pg_database where datname = ${name}`).length) return;
    // Built under another name and renamed when complete: a killed run leaves no half-made template.
    const building = `${name}_building`;
    await admin.unsafe(`drop database if exists ${building} with (force)`);
    await admin.unsafe(`create database ${building} owner finance_owner`);
    const u = new URL(DATABASE_URL!);
    u.pathname = `/${building}`;
    const sql = connect(u.toString());
    const owner = connect(urlAs(u.toString(), "finance_owner"));
    try {
      await sql.unsafe(HARDENING(building));
      await migrate(owner);
      await seedCategories(owner);
    } finally {
      await owner.end({ timeout: 5 });
      await sql.end({ timeout: 5 });
    }
    await admin.unsafe(`alter database ${building} rename to ${name}`);
  });
  return name;
}

/** A new database owned by finance_owner on the server DATABASE_URL points to: migrated by finance_owner and seeded unless `migrate: false`. */
export async function freshDb(opts: { migrate?: boolean } = {}): Promise<Db> {
  const admin = connect(DATABASE_URL);
  await ensureRoles(admin);
  const name = `finance_int_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const from = opts.migrate === false ? "" : ` template ${await (template ??= buildTemplate(admin))}`;
  await admin.unsafe(`create database ${name} owner finance_owner${from}`);
  const u = new URL(DATABASE_URL!);
  u.pathname = `/${name}`;
  const url = u.toString();
  const appUrl = urlAs(url, "finance_app");
  const ownerUrl = urlAs(url, "finance_owner");
  const sql = connect(url);
  // The hardening scripts/postgres-init/10-finance-roles.sh applies (a test checks they match). A copy
  // of the template keeps its schema and function privileges but not those on the database itself.
  await sql.unsafe(HARDENING(name));
  const owner = connect(ownerUrl);
  const app = connect(appUrl);
  appPools.set(sql, app);
  return {
    sql,
    app,
    owner,
    url,
    appUrl,
    ownerUrl,
    name,
    async drop() {
      await app.end({ timeout: 5 });
      await owner.end({ timeout: 5 });
      await sql.end({ timeout: 5 });
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

// The functions under test, callable the way the tests always called them: with the superuser
// connection first. Each runs on finance_app inside the context the production caller would set
// (a member for a route, the household with the worker flag for a job), so RLS applies for real.

/** The household of a file, read as the superuser (a missing file gets a household that owns nothing). */
const householdOfFile = async (sql: Sql, fileId: string) => ((await sql`select household_id from files where id = ${fileId}`)[0]?.household_id as string | undefined) ?? crypto.randomUUID();

/** What the worker does with a parse job. */
export async function parseFile(sql: Sql, fileId: string, ...rest: [extract?: Parameters<typeof parseFileIn>[2], parse?: Parameters<typeof parseFileIn>[3], opts?: Parameters<typeof parseFileIn>[4]]) {
  return parseFileIn(workerRun(appOf(sql), await householdOfFile(sql, fileId)), fileId, ...rest);
}
/** What the worker does with a categorise job. */
export const categoriseHousehold = (sql: Sql, householdId: string) => categoriseHouseholdIn(workerRun(appOf(sql), householdId), householdId);
export const loadMappings = (sql: Sql, householdId: string) => withCtx(appOf(sql), { householdId, worker: true }, (tx) => loadMappingsIn(tx, householdId));
export const matchOnUpload = (sql: Sql, householdId: string, bytes: Uint8Array) => withCtx(appOf(sql), { householdId, worker: true }, (tx) => matchOnUploadIn(tx, householdId, bytes));
/** What a request does with an upload, as the member. */
export const ingest = (sql: Sql, who: Ctx, name: string, bytes: Uint8Array, csvMapping?: string) => withCtx(appOf(sql), who, (tx) => ingestIn(tx as Scoped, who, { name, bytes, source: "web", csvMapping }));
/** Identity resolution and the ingest token lookup run before any context exists, on the app pool. */
export const resolveIdentity = (sql: Sql, who: Identity, issuer?: string, log?: (m: string) => void) => resolveIdentityIn(appOf(sql), who, issuer, log);
export const authMiddleware = (sql: Sql, token: string, issuer?: string) => authMiddlewareIn(appOf(sql), token, issuer);
export const sqlDeps = (sql: Sql) => sqlDepsIn(appOf(sql));

/** The identity of a legacy owner string (the user and household are created unbound when missing), as the backend resolves `x-finance-user`. */
export const asOwner = (sql: Sql, owner: string) => resolveIdentity(sql, { username: owner });

/** Middleware for test apps: the person from a header (a test label, resolved like the legacy `x-finance-user`), then the rest of the request in that household's context exactly as the backend runs it. */
export const ownerMiddleware = (sql: Sql, header = "x-owner"): MiddlewareHandler<Env> => async (c, next) => {
  const r = await asOwner(sql, c.req.header(header) ?? "");
  c.set("userId", r.userId);
  c.set("householdId", r.householdId);
  return inRequest(appOf(sql), c, next);
};

/** Store bytes and register them as an owner's file. Returns the file id. */
export async function addFile(sql: Sql, owner: string, name: string, kind: string, mime: string, bytes: Uint8Array | string): Promise<string> {
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const sha = (await blobs().put(b)).sha256;
  const { householdId } = await asOwner(sql, owner);
  const [row] = await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${householdId}, ${sha}, ${name}, ${mime}, ${b.length}, ${kind}) returning id`;
  return row!.id as string;
}

/** The household id of a legacy owner label (what the tests call a person), for SQL fragments: `where household_id = ${hid(owner)}`. */
export const hid = (sql: Sql, owner: string) => sql`(select id from households where legacy_owner = ${owner})`;

/** The routes under test, the person taken from the `x-owner` header. */
export async function routes(sql: Sql) {
  const { money } = await import("./routes/money");
  const { csvRoutes } = await import("./routes/csv");
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(sql));
  app.route("/v1", money());
  app.route("/v1", csvRoutes());
  return async (owner: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
}

/** Apply the migrations before `bound` exactly as the runner would, so data can exist when the next one arrives. */
export async function migrateBefore(sql: Sql, bound: string) {
  const done = new Set((await sql`select name from schema_migrations`.catch(() => [])).map((r) => r.name as string));
  for (const f of files.filter((f) => f < bound && !done.has(f))) {
    await sql.unsafe(readFileSync(new URL(f, DIR), "utf8"));
    await sql`insert into schema_migrations (name) values (${f})`;
  }
}

/** The rows an old backend writes: tagged with `owner` only (household_id stays null), one of every kind. `n` makes keys unique. */
export async function seedOwner(sql: Sql, owner: string, n: number) {
  const [file] = await sql`insert into files (owner, sha256, name, mime, size, kind) values (${owner}, ${"sha" + n}, 'a.pdf', 'application/pdf', 1, 'statement') returning id`;
  await sql`insert into parses (file_id, parser, parser_version, status) values (${file!.id}, 'p', 'v', 'ok')`;
  const [acct] = await sql`insert into accounts (owner, kind, number) values (${owner}, 'account', ${"CH" + n}) returning id`;
  await sql`insert into statements (owner, account_id, file_id, opening, closing, reconciled) values (${owner}, ${acct!.id}, ${file!.id}, 0, 100, true)`;
  const [e] = await sql`insert into transactions (owner, account_id, file_id, booking_date, amount, text, dedupe_key) values (${owner}, ${acct!.id}, ${file!.id}, '2025-01-01', -100, 'Pizzeria Roma', ${"k1-" + n}) returning id`;
  const [i] = await sql`insert into transactions (owner, account_id, file_id, booking_date, amount, text, dedupe_key) values (${owner}, ${acct!.id}, ${file!.id}, '2025-01-02', 100, 'Rueckzahlung', ${"k2-" + n}) returning id`;
  await sql`insert into reimbursements (owner, expense_id, income_id) values (${owner}, ${e!.id}, ${i!.id})`;
  await sql`insert into trades (owner, file_id, kind, trade_date, gross, total, dedupe_key) values (${owner}, ${file!.id}, 'buy', '2025-01-03', 1, 1, ${"t" + n})`;
  await sql`insert into holdings (owner, file_id, as_of, isin, name, currency, units, price, value) values (${owner}, ${file!.id}, '2025-01-31', ${"CH000000000" + n}, 'Muster Fonds', 'CHF', 1, 1, 1)`;
  await sql`insert into fees (owner, file_id, kind, fee_date, amount, dedupe_key) values (${owner}, ${file!.id}, 'custody', '2025-01-31', 5, ${"f" + n})`;
  await sql`insert into categories (id, owner, name, kind) values (${"c" + n}, '*', 'Cat', 'expense') on conflict do nothing`;
  await sql`insert into rules (owner, field, pattern, category_id) values (${owner}, 'merchant', ${"roma" + n}, ${"c" + n})`;
  await sql`insert into budgets (owner, category_id, monthly_limit) values (${owner}, ${"c" + n}, 500)`;
  await sql`insert into goals (owner, name, target) values (${owner}, 'Ferien', 1000)`;
  await sql`insert into settings (owner, key, value) values (${owner}, ${"own_names_" + n}, '[]')`;
  await sql`insert into ingest_tokens (owner, name, token_hash) values (${owner}, 'iPhone', ${"hash" + n})`;
  await sql`insert into jobs (kind, payload) values ('parse', ${sql.json({ fileId: file!.id })})`;
  await sql`insert into jobs (kind, payload) values ('categorise', ${sql.json({ owner })})`;
}
