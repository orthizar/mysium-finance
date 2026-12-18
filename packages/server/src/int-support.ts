import "./int-env";
import { connect, migrate, type Sql } from "@finance/core";
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, test } from "bun:test";
import { Hono } from "hono";
import { seedCategories } from "./categorise-job";
import { resolveIdentity, type Env } from "./identity";
import { put } from "./store";

/** The server's database tests need a Postgres: they run when DATABASE_URL is set and are reported as skipped otherwise. */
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
  let db: Db;
  beforeAll(async () => { db = await freshDb(opts); });
  afterAll(async () => { await db?.drop(); });
  body(() => db);
}

export interface Db {
  sql: Sql;
  url: string;
  drop(): Promise<void>;
}

/** A new database on the server DATABASE_URL points to, migrated and seeded unless `migrate: false`. */
export async function freshDb(opts: { migrate?: boolean } = {}): Promise<Db> {
  const admin = connect(DATABASE_URL);
  const name = `finance_int_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.unsafe(`create database ${name}`);
  const u = new URL(DATABASE_URL!);
  u.pathname = `/${name}`;
  const url = u.toString();
  const sql = connect(url);
  if (opts.migrate !== false) {
    await migrate(sql);
    await seedCategories(sql);
  }
  return {
    sql,
    url,
    async drop() {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

/** The identity of a legacy owner string (the user and household are created unbound when missing), as the backend resolves `x-finance-user`. */
export const asOwner = (sql: Sql, owner: string) => resolveIdentity(sql, { username: owner });

/** Store bytes and register them as an owner's file. Returns the file id. */
export async function addFile(sql: Sql, owner: string, name: string, kind: string, mime: string, bytes: Uint8Array | string): Promise<string> {
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const sha = await put(b);
  const { householdId } = await asOwner(sql, owner);
  const [row] = await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${householdId}, ${sha}, ${name}, ${mime}, ${b.length}, ${kind}) returning id`;
  return row!.id as string;
}

/** The household id of a legacy owner label (what the tests call a person), for SQL fragments: `where household_id = ${hid(owner)}`. */
export const hid = (sql: Sql, owner: string) => sql`(select id from households where legacy_owner = ${owner})`;

/** The routes under test, the person taken from the `x-owner` header (a test label, resolved like the legacy `x-finance-user`) instead of the backend's token check. */
export async function routes(sql: Sql) {
  const { money } = await import("./routes/money");
  const { csvRoutes } = await import("./routes/csv");
  const app = new Hono<Env>();
  app.use("*", async (c, next) => {
    const r = await asOwner(sql, c.req.header("x-owner") ?? "");
    c.set("userId", r.userId);
    c.set("householdId", r.householdId);
    await next();
  });
  app.route("/v1", money(sql));
  app.route("/v1", csvRoutes(sql));
  return async (owner: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
}

const DIR = new URL("../../core/src/db/migrations/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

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
