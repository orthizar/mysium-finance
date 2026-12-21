import { assertMigrated, assertPoliciesApply, assertSafeRole, connect, type Sql } from "@finance/core";

/**
 * The application connection of RFC 0001 stage 3, for the backend and the worker alike.
 *
 *  DATABASE_URL  finance_app: DML only, bound by row-level security.
 *
 * Neither process migrates or holds the schema owner's credentials: the one-shot `migrate` service
 * does that and exits before they start. They refuse to start, with one line saying why, when the
 * role is a superuser or has BYPASSRLS, when the database is not fully migrated, or when no policy
 * applies to the role.
 */
export async function openDatabase(): Promise<Sql> {
  const sql = connect();
  try {
    await assertSafeRole(sql);
    await assertMigrated(sql);
    await assertPoliciesApply(sql);
  } catch (e) {
    await sql.end({ timeout: 1 });
    throw e;
  }
  return sql;
}
