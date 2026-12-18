import { assertPoliciesApply, assertSafeRole, connect, migrate, type Sql } from "@finance/core";
import { seedCategories } from "./categorise-job";

/**
 * The two database connections of RFC 0001 stage 3.
 *
 *  DATABASE_URL          finance_app: the backend and the worker at run time (DML only, bound by row-level security)
 *  DATABASE_MIGRATE_URL  finance_owner: `migrate()` and the category preset, nothing else. When it is unset
 *                        the runtime URL is used for both, so a deployment with one login that owns the schema
 *                        still starts; the runtime guard below applies to the runtime role either way.
 *
 * Both refuse to start when the runtime role is a superuser or has BYPASSRLS, before anything is migrated.
 */

/** The backend: guard, migrate and seed under the owner, then check the policies reach the runtime role. */
export async function openBackendDatabase(): Promise<Sql> {
  const sql = connect();
  await assertSafeRole(sql);
  const url = process.env.DATABASE_MIGRATE_URL;
  const owner = url ? connect(url, process.env.DATABASE_MIGRATE_PASSWORD_FILE) : sql;
  try {
    await migrate(owner);
    await seedCategories(owner);
  } finally {
    if (owner !== sql) await owner.end({ timeout: 5 });
  }
  await assertPoliciesApply(sql);
  return sql;
}

/**
 * The worker never migrates (it has no owner credentials): it checks the role, then waits for the
 * backend to have migrated, so a first start of the whole stack needs no ordering.
 */
export async function openWorkerDatabase(waitMs = 120_000, sleep = (ms: number) => Bun.sleep(ms)): Promise<Sql> {
  const sql = connect();
  await assertSafeRole(sql);
  const t0 = Date.now();
  for (;;) {
    try {
      await assertPoliciesApply(sql);
      return sql;
    } catch (e) {
      if (Date.now() - t0 > waitMs) throw e;
      console.log(`[worker] waiting for the backend to migrate the database: ${e instanceof Error ? e.message : e}`);
      await sleep(3000);
    }
  }
}
