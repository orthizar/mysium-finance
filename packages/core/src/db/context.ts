import type postgres from "postgres";
import type { Db, Sql } from "./index";

/**
 * The second wall (RFC 0001 stage 3): every query of a request or a job runs inside a transaction
 * that carries who is asking, as three transaction-local Postgres settings the row-level security
 * policies read (`app_household()`, `app_user()`, `app.worker`; migration 009). Without them every
 * data table returns nothing and refuses inserts.
 */

declare const scoped: unique symbol;

/**
 * A transaction that carries a household context. Handlers and jobs receive this and never the
 * pool: the only way to get one is `withCtx`. It is a postgres.js transaction (tagged templates work)
 * that `db()` also accepts (Drizzle queries and nested `transaction()`s, which become savepoints).
 */
export type Scoped = postgres.TransactionSql & { readonly [scoped]: true };

/** A member's context: their household and themself (a private row is visible to its owner only). */
export interface UserCtx {
  householdId: string;
  userId: string;
  worker?: false;
}
/** The worker's context: one household, no person (it sees private rows too, and never two households). */
export interface WorkerCtx {
  householdId: string;
  userId?: undefined;
  worker: true;
}
export type Ctx = UserCtx | WorkerCtx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The pool behind a `Sql` or a `Db`. */
const poolOf = (x: Sql | Db): Sql => ("$client" in x ? (x.$client as Sql) : (x as Sql));

/**
 * Run `fn` in a transaction with the context set. The settings go in through a parameterised
 * `set_config(..., true)` only (never SET, never a string built from the values); `true` makes them
 * local to this transaction, so a pooled connection never carries a household into the next request.
 * Rolls back when `fn` throws.
 */
export async function withCtx<T>(from: Sql | Db, ctx: Ctx, fn: (tx: Scoped) => Promise<T>): Promise<T> {
  if (!UUID.test(ctx.householdId)) throw new Error("withCtx: householdId is not a uuid");
  if (ctx.worker) {
    if (ctx.userId !== undefined) throw new Error("withCtx: the worker acts for a household, not a person");
  } else if (!ctx.userId || !UUID.test(ctx.userId)) throw new Error("withCtx: userId is not a uuid");
  const pool = poolOf(from);
  return pool.begin(async (raw) => {
    const tx = raw as unknown as Scoped;
    await raw`select set_config('app.household_id', ${ctx.householdId}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true), set_config('app.worker', ${ctx.worker ? "on" : ""}, true)`;
    // Make the transaction usable by Drizzle: it reads the client options, and opens nested transactions with begin().
    Object.defineProperty(raw, "options", { value: pool.options, configurable: true });
    (raw as unknown as { begin: unknown }).begin = (f: (s: postgres.TransactionSql) => unknown) => raw.savepoint(f as never);
    return fn(tx);
  }) as Promise<T>;
}

/**
 * Refuse a connection whose role can bypass row-level security: a superuser or a BYPASSRLS role
 * would make the policies meaningless. Called at startup by the backend and the worker.
 */
export async function assertSafeRole(sql: Sql): Promise<void> {
  const [r] = await sql`select current_user as role, rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
  if (!r) throw new Error("cannot read the current database role");
  if (r.rolsuper || r.rolbypassrls)
    throw new Error(`refusing to start: database role "${r.role}" is a superuser or has BYPASSRLS, so row-level security would not apply. Connect as finance_app (docs/architecture.md, Row-level security).`);
}

/**
 * Refuse a connection no policy applies to (a role other than finance_app, or the roles were created
 * after migration 009 ran): every table would then answer nothing and the app would look empty.
 */
export async function assertPoliciesApply(sql: Sql): Promise<void> {
  const [r] = await sql`
    select current_user as role, exists (
      select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
      where p.polname = 'household' and c.relname = 'files' and c.relnamespace = 'public'::regnamespace
        and (0 = any(p.polroles) or (select oid from pg_roles where rolname = current_user) = any(p.polroles))) as ok`;
  if (!r?.ok)
    throw new Error(`refusing to start: no row-level security policy applies to the database role "${r?.role}". Connect as finance_app, and create the roles before migration 009 (docs/architecture.md, Row-level security).`);
}
