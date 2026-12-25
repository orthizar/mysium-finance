import { alias, db, orm, schema, UNCATEGORISED, withCtx, type Db, type Scoped, type Sql } from "@finance/core";
import type { Context } from "hono";
import type { Env } from "./identity";

const { and, eq, isNull, or } = orm;

/** A column of any table (the operators accept it; drizzle-orm itself is a dependency of core only). */
type AnyPgColumn = Parameters<typeof eq>[0];

/**
 * Who is asking, as the auth middleware resolved it. Both are required: a request without a
 * household and a user never reaches a handler (401), so no query can run unscoped by accident.
 */
export interface Ctx {
  householdId: string;
  userId: string;
}

/** The context of a request handler. */
export const ctxOf = (c: Context<Env>): Ctx => ({ householdId: c.get("householdId"), userId: c.get("userId") });

/**
 * Runs `fn` in a short transaction carrying a household context. Jobs take this instead of a
 * transaction: they read in one `run`, do the heavy work (OCR, parsing, training) holding no
 * connection, and write in a second `run`.
 */
export type Run = <T>(fn: (tx: Scoped) => Promise<T>) => Promise<T>;
/** The worker's `Run` for one household (worker flag, no person). */
export const workerRun = (pool: Sql, householdId: string): Run => (fn) => withCtx(pool, { householdId, worker: true }, fn);

/** The request's transaction (household context set): the only database handle of a handler. */
export const txOf = (c: Context<Env>): Scoped => c.get("tx");
/** The typed query builder over the request's transaction. */
export const dbOf = (c: Context<Env>): Db => db(c.get("tx"));

/** Serialises, per household, changes of who may see a row and deletions that must know it. */
export const lockPrivacy = (sql: Scoped, householdId: string) => sql`select pg_advisory_xact_lock(hashtextextended(${`privacy|${householdId}`}, 0))`;

/**
 * Serialises, per household, "is such a job already waiting?" with queueing one, so a retry and a
 * fresh request cannot both queue it. Held until the request's transaction commits.
 */
export const lockJobs = (sql: Scoped, householdId: string) => sql`select pg_advisory_xact_lock(hashtextextended(${`jobs|${householdId}`}, 0))`;

/** A table that belongs to one household. */
type InHousehold = { householdId: AnyPgColumn };
/** ...and whose rows can be private to one member (null = shared with the household). */
type Private = InHousehold & { privateTo: AnyPgColumn };

/**
 * THE visibility condition, built in one place (RFC 0001):
 *   tables with `private_to`:  household_id = ctx.householdId and (private_to is null or private_to = ctx.userId)
 *   other tables:              household_id = ctx.householdId
 * Every query of a request handler puts this (or `householdOf`) in its where clause, for every
 * table it reads, joins or writes, aliases included.
 */
export function visible(t: Private, ctx: Ctx): ReturnType<typeof and>;
export function visible(t: InHousehold, ctx: Ctx): ReturnType<typeof and>;
export function visible(t: InHousehold & { privateTo?: AnyPgColumn }, ctx: Ctx) {
  return visibleTo(t, ctx.householdId, ctx.userId);
}

/**
 * The same condition for a viewer who may be nobody: `viewer` null sees shared rows only. The worker
 * parses a file as the person the file is private to (or as nobody when it is shared).
 */
export function visibleTo(t: InHousehold & { privateTo?: AnyPgColumn }, householdId: string, viewer: string | null) {
  const mine = eq(t.householdId, householdId);
  if (!t.privateTo) return mine;
  return and(mine, viewer === null ? isNull(t.privateTo) : or(isNull(t.privateTo), eq(t.privateTo, viewer)));
}

/** False for a booking that is listed but not counted (RFC 0010: `held`). Every total puts this in its where clause. */
export const counted = (t: { held: AnyPgColumn }) => isNull(t.held);

/**
 * Income bookings whose payback link the caller may count: the link, its expense and its income are
 * all visible. A link to somebody's private expense is ignored, so the shared income stays income.
 */
export function visibleIncomeIds(d: Db, ctx: Ctx) {
  const e = alias(schema.transactions, "le");
  const i = alias(schema.transactions, "li");
  const r = schema.reimbursements;
  return d
    .select({ id: r.incomeId })
    .from(r)
    .innerJoin(e, eq(e.id, r.expenseId))
    .innerJoin(i, eq(i.id, r.incomeId))
    .where(and(visible(r, ctx), visible(e, ctx), visible(i, ctx), counted(e), counted(i)));
}

/**
 * Household-wide, private rows included: for the worker only, which acts for the household and
 * for no person (categorising a household trains on all of its bookings, and parsing must see
 * every file). Never used by a request handler.
 */
export const householdOf = (t: InHousehold, householdId: string) => eq(t.householdId, householdId);

/** The preset categories (household null) and the household's own. */
export const categoriesOf = (householdId: string) => or(isNull(schema.categories.householdId), eq(schema.categories.householdId, householdId));

/**
 * False for money in that nobody has categorised: it is not known to be a refund, so it is not
 * netted against spending. Money in under an expense category is a refund there and does net.
 */
export function netsSpending(t: { amount: orm.SQLWrapper; categoryId: orm.SQLWrapper }) {
  return orm.sql`(${t.amount} <= 0 or coalesce(${t.categoryId}, ${UNCATEGORISED}) <> ${UNCATEGORISED})`;
}
