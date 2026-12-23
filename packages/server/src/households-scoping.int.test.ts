import { migrate, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { freshDb, integration, migrateBefore, seedOwner } from "./int-support";

/** A top-level database test: skipped without DATABASE_URL, a failure under REQUIRE_DATABASE (the suite itself creates its own databases). */
const dbTest = (name: string, fn: () => Promise<void>) => integration(name, () => void test(name, fn, 60_000));

// Migration 008 (RFC 0001 stage 2): on an empty database, and on one an "old backend" kept writing owner-only
// rows to after 007 had run. Synthetic data only.
const SQL_008 = readFileSync(new URL("../../core/src/db/migrations/008_households_scoping.sql", import.meta.url), "utf8");
const ENFORCED = ["files", "accounts", "statements", "transactions", "trades", "holdings", "rules", "budgets", "goals", "reimbursements", "settings", "ingest_tokens", "parses", "fees"];
const WITH_OWNER = ["files", "accounts", "statements", "transactions", "trades", "holdings", "rules", "budgets", "goals", "reimbursements", "settings", "ingest_tokens", "fees", "categories"];
const ALL = [...ENFORCED, "jobs", "categories", "users", "households", "memberships"];
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

dbTest("008 on an empty database: household_id is mandatory (jobs excepted), owner is optional, no users appear", async () => {
  const fresh = await freshDb({ migrate: false });
  const { sql } = fresh;
  try {
    await migrate(sql);
    expect((await sql`select (select count(*) from users)::int as u, (select count(*) from households)::int as h`)[0]).toEqual({ u: 0, h: 0 });
    for (const t of [...ENFORCED, "jobs", "categories"]) {
      const [c] = await sql`select is_nullable from information_schema.columns where table_name = ${t} and column_name = 'household_id'`;
      expect({ t, nullable: c!.is_nullable }).toEqual({ t, nullable: t === "jobs" || t === "categories" ? "YES" : "NO" });
    }
    for (const t of WITH_OWNER) {
      const [c] = await sql`select is_nullable, column_default from information_schema.columns where table_name = ${t} and column_name = 'owner'`;
      expect({ t, c: { ...c } }).toEqual({ t, c: { is_nullable: "YES", column_default: null } });
    }
    // No unique key, primary key or index is left on `owner`.
    const left = await sql`select indexname from pg_indexes where schemaname = 'public' and indexdef ~ '\\(([^)]*, )?owner[,)]'`;
    expect(left.map((r) => r.indexname)).toEqual([]);
  } finally {
    await fresh.drop();
  }
});

dbTest("008 on a seeded database: stragglers of an old backend are tagged, NOT NULL then holds, a second run changes nothing", async () => {
  const fresh = await freshDb({ migrate: false });
  const { sql } = fresh;
  try {
    await migrateBefore(sql, "007");
    await seedOwner(sql, "anna", 1);
    await seedOwner(sql, "ben", 2);
    await migrateBefore(sql, "008"); // 007: households for anna and ben, everything tagged

    // The old backend keeps running after 007: owner-only rows for anna, and an owner nobody has a household for.
    await seedOwner(sql, "anna", 3);
    await seedOwner(sql, "carl", 4);
    await sql`insert into categories (id, owner, name, kind) values ('anna.custom', 'anna', 'Mein Konto', 'expense')`;
    expect((await sql`select count(*)::int as n from files where household_id is null`)[0]!.n).toBe(2);

    await migrateBefore(sql, "017"); // 008 to 016; 017 replaces a key that 008 adds

    for (const t of ENFORCED) expect({ t, untagged: (await sql.unsafe(`select 1 from ${t} where household_id is null`)).length }).toEqual({ t, untagged: 0 });
    // Every row sits in the household that carries its owner string, carl included (a household was made for him).
    for (const t of WITH_OWNER.filter((t) => t !== "categories")) {
      const rows = await sql.unsafe(`select x.owner, h.legacy_owner from ${t} x join households h on h.id = x.household_id`);
      expect(rows.length).toBeGreaterThanOrEqual(3);
      for (const r of rows) expect({ t, owner: r.owner, tagged: r.legacy_owner }).toEqual({ t, owner: r.owner, tagged: r.owner });
    }
    const hh = await sql`select h.legacy_owner, m.role, u.username from households h join memberships m on m.household_id = h.id join users u on u.id = m.user_id order by 1`;
    expect(hh.map((h) => ({ ...h }))).toEqual([
      { legacy_owner: "anna", role: "admin", username: "anna" },
      { legacy_owner: "ben", role: "admin", username: "ben" },
      { legacy_owner: "carl", role: "admin", username: "carl" },
    ]);
    // The new column exists and legacy files stay null.
    expect((await sql`select count(*)::int as n from files where uploaded_by is not null`)[0]!.n).toBe(0);
    // Parses follow their file; jobs follow their file or the owner in their payload; tokens get the household's admin.
    expect((await sql`select h.legacy_owner as o, count(*)::int as n from parses p join households h on h.id = p.household_id group by 1 order by 1`).map((r) => ({ ...r }))).toEqual([{ o: "anna", n: 2 }, { o: "ben", n: 1 }, { o: "carl", n: 1 }]);
    expect((await sql`select count(*)::int as n from jobs where household_id is null`)[0]!.n).toBe(0);
    expect((await sql`select h.legacy_owner as o, count(*)::int as n from jobs j join households h on h.id = j.household_id group by 1 order by 1`).map((r) => ({ ...r }))).toEqual([{ o: "anna", n: 4 }, { o: "ben", n: 2 }, { o: "carl", n: 2 }]);
    expect((await sql`select count(*)::int as n from ingest_tokens where user_id is null`)[0]!.n).toBe(0);
    // Categories: the preset stays null, the custom one belongs to anna's household.
    expect((await sql`select id, household_id is null as preset from categories where id in ('c1', 'anna.custom') order by id`).map((r) => ({ ...r }))).toEqual([{ id: "anna.custom", preset: false }, { id: "c1", preset: true }]);
    expect((await sql`select h.legacy_owner from categories c join households h on h.id = c.household_id where c.id = 'anna.custom'`)[0]!.legacy_owner).toBe("anna");

    // Second run: the file alone, then the runner.
    const snap = async () => JSON.stringify(await Promise.all(ALL.map((t) => sql.unsafe(`select * from ${t} order by 1, 2`))));
    const shape = async () => JSON.stringify([await sql`select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1`, await sql`select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as d from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`]);
    const [rows, shapes] = [await snap(), await shape()];
    await sql.unsafe(SQL_008);
    expect(await snap()).toBe(rows);
    expect(await shape()).toBe(shapes);
    await migrateBefore(sql, "017");
    expect(await snap()).toBe(rows);
    await migrate(sql);

    // The swapped keys: unique within a household, free across households.
    const [a] = await sql`select id from households where legacy_owner = 'anna'`;
    const [b] = await sql`select id from households where legacy_owner = 'ben'`;
    const file = (h: string, sha: string) => sql`insert into files (household_id, sha256, name, mime, size, kind) values (${h}, ${sha}, 'x.pdf', 'application/pdf', 1, 'statement')`;
    expect(await code(file(a!.id, "same"))).toBe("ok");
    expect(await code(file(b!.id, "same"))).toBe("ok");
    expect(await code(file(a!.id, "same"))).toBe("23505");
    const acct = (h: string, n: string) => sql`insert into accounts (household_id, kind, number) values (${h}, 'account', ${n})`;
    expect([await code(acct(a!.id, "X1")), await code(acct(b!.id, "X1")), await code(acct(a!.id, "X1"))]).toEqual(["ok", "ok", "23505"]);
    // Settings: one household value per key, personal values per user; budgets: one limit per household and category.
    const [u] = await sql`select u.id from users u join memberships m on m.user_id = u.id where m.household_id = ${a!.id}`;
    const setting = (h: string, key: string, user: string | null) => sql`insert into settings (household_id, user_id, key, value) values (${h}, ${user}, ${key}, '1')`;
    expect(await code(setting(a!.id, "k", null))).toBe("ok");
    expect(await code(setting(a!.id, "k", null))).toBe("23505");
    expect(await code(setting(b!.id, "k", null))).toBe("ok");
    expect(await code(setting(a!.id, "k", u!.id))).toBe("ok");
    expect(await code(setting(a!.id, "k", u!.id))).toBe("23505");
    expect(await code(sql`insert into budgets (household_id, category_id, monthly_limit) values (${a!.id}, 'c1', 1)`)).toBe("23505");
    expect(await code(sql`insert into budgets (household_id, category_id, monthly_limit) values (${a!.id}, 'c2', 1)`)).toBe("ok");
    // A row with no household cannot be written any more, and owner is optional.
    expect(await code(sql`insert into goals (name, target) values ('x', 1)`)).toBe("23502");
    expect(await code(sql`insert into goals (household_id, name, target) values (${a!.id}, 'x', 1)`)).toBe("ok");
  } finally {
    await fresh.drop();
  }
});

dbTest("008 is all or nothing: a row it cannot tag stops the migration and leaves the database as 007 left it", async () => {
  const fresh = await freshDb({ migrate: false });
  const { sql } = fresh;
  try {
    await migrateBefore(sql, "008");
    await seedOwner(sql, "anna", 1);
    // An orphaned parse (its file row gone through a manual repair, without cascade) cannot be tagged from anywhere.
    await sql`alter table parses drop constraint parses_file_id_fkey`;
    await sql`insert into parses (file_id, parser, parser_version, status) values (${crypto.randomUUID()}, 'p', 'v', 'ok')`;
    await expect(migrate(sql)).rejects.toThrow();
    expect((await sql`select 1 from schema_migrations where name = '008_households_scoping.sql'`).length).toBe(0);
    // Nothing of it stuck: owner is still mandatory, the old keys are still there, the household 008 would have created for anna is gone again.
    expect((await sql`select is_nullable from information_schema.columns where table_name = 'files' and column_name = 'owner'`)[0]!.is_nullable).toBe("NO");
    expect((await sql`select 1 from pg_constraint where conname = 'files_owner_sha256_key'`).length).toBe(1);
    expect((await sql`select count(*)::int as n from households`)[0]!.n).toBe(0);
    expect(await code(sql`select private_to from fees limit 1`)).toBe("42703");
  } finally {
    await fresh.drop();
  }
});
