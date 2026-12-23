// Drift check against a real Postgres. Skips without DATABASE_URL (a role that may CREATE
// DATABASE, e.g. the CI service container's superuser). Builds two scratch databases:
//   A: the migrations, applied by the real runner
//   B: the SQL drizzle-kit generates from schema.ts alone
// and compares what Postgres reports about them. Any difference means schema.ts and the
// migrations disagree about a table, column, type, default, check, key or index.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { migrate } from "./index";
import { schemaSql } from "../test-support/drizzle";

const url = process.env.DATABASE_URL;

async function catalog(sql: postgres.Sql) {
  const columns = await sql`
    select c.relname as tbl, a.attname as col, format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as notnull, pg_get_expr(d.adbin, d.adrelid) as dflt
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid and c.relkind = 'r'
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attnum > 0 and not a.attisdropped
    order by 1, 2`;
  const constraints = await sql`
    select c.conrelid::regclass::text as tbl, c.conname as name, c.contype as type,
           pg_get_constraintdef(c.oid) as def
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace and n.nspname = 'public'
    where c.contype <> 't' -- constraint triggers are not part of schema.ts
    order by 1, 2`;
  const indexes = await sql`
    select tablename as tbl, indexname as name, indexdef as def
    from pg_indexes where schemaname = 'public' order by 1, 2`;
  return {
    columns: columns.map((r) => `${r.tbl}.${r.col} ${r.type}${r.notnull ? " not null" : ""} default ${r.dflt ?? "-"}`),
    constraints: constraints.map((r) => `${r.tbl} ${r.name} ${r.type} ${r.def}`),
    indexes: indexes.map((r) => `${r.tbl} ${r.name} ${r.def}`),
  };
}

describe.skipIf(!url)("schema.ts vs migrations on a fresh Postgres", () => {
  const suffix = Math.random().toString(36).slice(2, 8);
  const names = { a: `drift_mig_${suffix}`, b: `drift_drz_${suffix}` };
  const at = (db: string) => {
    const u = new URL(url!);
    u.pathname = `/${db}`;
    return u.toString();
  };
  let admin: postgres.Sql;

  beforeAll(async () => {
    admin = postgres(url!, { max: 1 });
    for (const db of Object.values(names)) await admin.unsafe(`create database ${db}`);
  });
  afterAll(async () => {
    for (const db of Object.values(names)) await admin.unsafe(`drop database if exists ${db} with (force)`);
    await admin.end();
  });

  test("the same tables, columns, constraints and indexes", async () => {
    const a = postgres(at(names.a), { max: 1, onnotice: () => {} });
    const b = postgres(at(names.b), { max: 1, onnotice: () => {} });
    try {
      const origLog = console.log;
      console.log = () => {}; // migrate() logs every applied file
      try {
        await migrate(a);
      } finally {
        console.log = origLog;
      }
      await b.unsafe(await schemaSql());
      const [fromMigrations, fromSchema] = [await catalog(a), await catalog(b)];
      expect(fromSchema.columns).toEqual(fromMigrations.columns);
      expect(fromSchema.constraints).toEqual(fromMigrations.constraints);
      expect(fromSchema.indexes).toEqual(fromMigrations.indexes);
      expect(fromMigrations.columns.length).toBeGreaterThan(100);
    } finally {
      await a.end();
      await b.end();
    }
  }, 120_000);
});
