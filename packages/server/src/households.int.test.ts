import { migrate, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { freshDb, integration, migrateBefore, seedOwner as seed } from "./int-support";

/** A top-level database test: skipped without DATABASE_URL, a failure under REQUIRE_DATABASE (the suite itself creates its own databases). */
const dbTest = (name: string, fn: () => Promise<void>) => integration(name, () => void test(name, fn, 30_000));

// Migration 007 (RFC 0001 stage 1, applied without 008) on an empty database and on one that already holds two owners' data.
// Synthetic data only.
const DIR = new URL("../../core/src/db/migrations/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const HOUSEHOLD_TABLES = ["files", "accounts", "statements", "transactions", "trades", "holdings", "rules", "budgets", "goals", "reimbursements", "settings", "ingest_tokens", "parses", "fees", "jobs"];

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
