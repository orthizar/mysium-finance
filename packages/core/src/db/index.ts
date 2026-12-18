import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { readdir } from "node:fs/promises";

export type Sql = postgres.Sql;

/** The typed query builder over the same pool as `Sql` (RFC 0002). Raw `Sql` keeps working beside it. */
export type Db = PostgresJsDatabase;
/** A pool, or a transaction (what `withCtx` hands out). */
export type Runner = Sql | postgres.TransactionSql;
export const db = (sql: Runner): Db => drizzle({ client: sql as Sql });
/** What a `Db` transaction callback receives. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** `passwordFile` defaults to DATABASE_PASSWORD_FILE; the migration connection passes DATABASE_MIGRATE_PASSWORD_FILE (a different role). */
export function connect(url = process.env.DATABASE_URL, passwordFile = process.env.DATABASE_PASSWORD_FILE, max = 5): Sql {
  if (!url) throw new Error("DATABASE_URL is not set");
  const pwFile = passwordFile;
  // A password written in the URL wins over the file (the one-off upgrade start with the old superuser, docs/architecture.md).
  const password = pwFile && !new URL(url).password ? require("node:fs").readFileSync(pwFile, "utf8").trim() : undefined;
  return postgres(url, { max, password, transform: { undefined: null } });
}

/** Apply migrations/*.sql in name order, each once, under an advisory lock. */
export async function migrate(sql: Sql) {
  const dir = new URL("./migrations/", import.meta.url).pathname;
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(424242)`;
    await tx`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
    const done = new Set((await tx`select name from schema_migrations`).map((r) => r.name as string));
    for (const f of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(f)) continue;
      await tx.unsafe(await Bun.file(dir + f).text());
      await tx`insert into schema_migrations (name) values (${f})`;
      console.log(`[db] applied ${f}`);
    }
  });
}
