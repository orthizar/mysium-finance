import { migrate, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { freshDb, integration } from "./int-support";

/** A top-level database test: skipped without DATABASE_URL, a failure under REQUIRE_DATABASE (the suite itself creates its own databases). */
const dbTest = (name: string, fn: () => Promise<void>) => integration(name, () => void test(name, fn, 30_000));

// Migration 007 (RFC 0001 stage 1, applied without 008) on an empty database and on one that already holds two owners' data.
// Synthetic data only.
const DIR = new URL("../../core/src/db/migrations/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const HOUSEHOLD_TABLES = ["files", "accounts", "statements", "transactions", "trades", "holdings", "rules", "budgets", "goals", "reimbursements", "settings", "ingest_tokens", "parses", "fees", "jobs"];

/** Apply the migrations before `bound` exactly as the runner would, so data can exist when the next one arrives. */
async function migrateBefore(sql: Sql, bound: string) {
  const done = new Set((await sql`select name from schema_migrations`.catch(() => [])).map((r) => r.name as string));
  for (const f of files.filter((f) => f < bound && !done.has(f))) {
    await sql.unsafe(readFileSync(new URL(f, DIR), "utf8"));
    await sql`insert into schema_migrations (name) values (${f})`;
  }
}

async function seed(sql: Sql, owner: string, n: number) {
  const [file] = await sql`insert into files (owner, sha256, name, mime, size, kind) values (${owner}, ${"sha" + n}, 'a.pdf', 'application/pdf', 1, 'statement') returning id`;
  await sql`insert into parses (file_id, parser, parser_version, status) values (${file!.id}, 'p', 'v', 'ok')`;
  const [acct] = await sql`insert into accounts (owner, kind, number) values (${owner}, 'account', ${"CH" + n}) returning id`;
  await sql`insert into statements (owner, account_id, file_id, opening, closing, reconciled) values (${owner}, ${acct!.id}, ${file!.id}, 0, 100, true)`;
  const [e] = await sql`insert into transactions (owner, account_id, file_id, booking_date, amount, text, dedupe_key) values (${owner}, ${acct!.id}, ${file!.id}, '2025-01-01', -100, 'Pizzeria Roma', 'k1') returning id`;
  const [i] = await sql`insert into transactions (owner, account_id, file_id, booking_date, amount, text, dedupe_key) values (${owner}, ${acct!.id}, ${file!.id}, '2025-01-02', 100, 'Rueckzahlung', 'k2') returning id`;
  await sql`insert into reimbursements (owner, expense_id, income_id) values (${owner}, ${e!.id}, ${i!.id})`;
  await sql`insert into trades (owner, file_id, kind, trade_date, gross, total, dedupe_key) values (${owner}, ${file!.id}, 'buy', '2025-01-03', 1, 1, 't1')`;
  await sql`insert into holdings (owner, file_id, as_of, isin, name, currency, units, price, value) values (${owner}, ${file!.id}, '2025-01-31', 'CH0000000001', 'Muster Fonds', 'CHF', 1, 1, 1)`;
  await sql`insert into fees (owner, file_id, kind, fee_date, amount, dedupe_key) values (${owner}, ${file!.id}, 'custody', '2025-01-31', 5, 'f1')`;
  await sql`insert into categories (id, owner, name, kind) values (${"c" + n}, '*', 'Cat', 'expense') on conflict do nothing`;
  await sql`insert into rules (owner, field, pattern, category_id) values (${owner}, 'merchant', 'roma', ${"c" + n})`;
  await sql`insert into budgets (owner, category_id, monthly_limit) values (${owner}, ${"c" + n}, 500)`;
  await sql`insert into goals (owner, name, target) values (${owner}, 'Ferien', 1000)`;
  await sql`insert into settings (owner, key, value) values (${owner}, 'own_names', '[]')`;
  await sql`insert into ingest_tokens (owner, name, token_hash) values (${owner}, 'iPhone', ${"hash" + n})`;
  await sql`insert into jobs (kind, payload) values ('parse', ${sql.json({ fileId: file!.id })})`;
  await sql`insert into jobs (kind, payload) values ('categorise', ${sql.json({ owner })})`;
}

dbTest("007 on an empty database creates the tables and no users", async () => {
  const fresh = await freshDb({ migrate: false });
  try {
    await migrateBefore(fresh.sql, "008");
    const [c] = await fresh.sql`select (select count(*) from users)::int as u, (select count(*) from households)::int as h, (select count(*) from memberships)::int as m`;
    expect(c).toEqual({ u: 0, h: 0, m: 0 });
    for (const t of HOUSEHOLD_TABLES) {
      const [col] = await fresh.sql`select is_nullable, data_type from information_schema.columns where table_name = ${t} and column_name = 'household_id'`;
      expect({ t, col }).toEqual({ t, col: { is_nullable: "YES", data_type: "uuid" } });
    }
    for (const t of ["accounts", "files", "statements", "transactions", "trades", "holdings"]) {
      const [col] = await fresh.sql`select 1 as x from information_schema.columns where table_name = ${t} and column_name = 'private_to'`;
      expect({ t, col: !!col }).toEqual({ t, col: true });
    }
  } finally {
    await fresh.drop();
  }
});

dbTest("007 backfills two owners: users, households, memberships and every row tagged; re-running it changes nothing", async () => {
  const fresh = await freshDb({ migrate: false });
  const { sql } = fresh;
  try {
    await migrateBefore(sql, "007");
    await seed(sql, "anna", 1);
    await seed(sql, "ben", 2);
    await migrateBefore(sql, "008");

    const users = await sql`select username, oidc_issuer, oidc_subject from users order by username`;
    expect(users.map((u) => ({ ...u }))).toEqual([
      { username: "anna", oidc_issuer: null, oidc_subject: null },
      { username: "ben", oidc_issuer: null, oidc_subject: null },
    ]);
    const hh = await sql`select h.name, h.legacy_owner, m.role, u.username from households h join memberships m on m.household_id = h.id join users u on u.id = m.user_id order by h.name`;
    expect(hh.map((h) => ({ ...h }))).toEqual([
      { name: "anna", legacy_owner: "anna", role: "admin", username: "anna" },
      { name: "ben", legacy_owner: "ben", role: "admin", username: "ben" },
    ]);

    // Every row of a table is tagged with the household of its owner; nothing is left null; the '*' preset is not a user.
    for (const t of HOUSEHOLD_TABLES.filter((t) => t !== "parses" && t !== "jobs")) {
      const rows = await sql.unsafe(`select x.owner, x.household_id, h.legacy_owner from ${t} x left join households h on h.id = x.household_id`);
      expect(rows.length).toBeGreaterThanOrEqual(2);
      for (const r of rows) expect({ t, owner: r.owner, tagged: r.legacy_owner }).toEqual({ t, owner: r.owner, tagged: r.owner });
    }
    const parses = await sql`select p.household_id, h.legacy_owner from parses p join files f on f.id = p.file_id left join households h on h.id = p.household_id order by 2`;
    expect(parses.map((p) => p.legacy_owner)).toEqual(["anna", "ben"]);
    const jobs = await sql`select kind, payload, h.legacy_owner from jobs j left join households h on h.id = j.household_id order by j.id`;
    expect(jobs.map((j) => j.legacy_owner)).toEqual(["anna", "anna", "ben", "ben"]);
    // The token belongs to its household's admin.
    const tok = await sql`select t.owner, u.username from ingest_tokens t join users u on u.id = t.user_id order by 1`;
    expect(tok.map((t) => ({ ...t }))).toEqual([{ owner: "anna", username: "anna" }, { owner: "ben", username: "ben" }]);
    expect((await sql`select count(*)::int as n from users where username = '*'`)[0]!.n).toBe(0);

    // Running the file again (as if the runner had lost its record) is a no-op.
    const snap = async () => JSON.stringify(await Promise.all(["users", "households", "memberships", ...HOUSEHOLD_TABLES].map((t) => sql.unsafe(`select * from ${t} order by 1, 2`))));
    const before = await snap();
    await sql.unsafe(readFileSync(new URL("007_households.sql", DIR), "utf8"));
    expect(await snap()).toBe(before);
  } finally {
    await fresh.drop();
  }
});
