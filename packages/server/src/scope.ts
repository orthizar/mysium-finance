import { db, orm, schema, type Db, type Scoped } from "@finance/core";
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

/** The request's transaction (household context set): the only database handle of a handler. */
export const txOf = (c: Context<Env>): Scoped => c.get("tx");
/** The typed query builder over the request's transaction. */
export const dbOf = (c: Context<Env>): Db => db(c.get("tx"));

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
  const mine = eq(t.householdId, ctx.householdId);
  return t.privateTo ? and(mine, or(isNull(t.privateTo), eq(t.privateTo, ctx.userId))) : mine;
}

/**
 * Household-wide, private rows included: for the worker only, which acts for the household and
 * for no person (categorising a household trains on all of its bookings, and parsing must see
 * every file). Never used by a request handler.
 */
export const householdOf = (t: InHousehold, householdId: string) => eq(t.householdId, householdId);

/** The preset categories (household null) and the household's own. */
export const categoriesOf = (householdId: string) => or(isNull(schema.categories.householdId), eq(schema.categories.householdId, householdId));
