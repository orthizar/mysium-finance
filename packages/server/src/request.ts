import { withCtx, type Sql } from "@finance/core";
import type { Context, Next } from "hono";
import type { Env } from "./identity";

class Rollback extends Error {}

/**
 * Run the rest of the request (`next`) inside a transaction that carries the household and user the
 * auth middleware resolved (RFC 0001 stage 3). Handlers read it with `txOf(c)` and have no other
 * database handle. The transaction commits when the response is not a server error and rolls back
 * when a handler throws or answers 5xx, so a failed request leaves nothing half-written.
 */
export async function inRequest(pool: Sql, c: Context<Env>, next: Next): Promise<void> {
  try {
    await withCtx(pool, { householdId: c.get("householdId"), userId: c.get("userId") }, async (tx) => {
      c.set("tx", tx);
      await next();
      if (c.error || c.res.status >= 500) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
