import { withCtx, type Sql } from "@finance/core";
import type { Context, Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Env } from "./identity";

class Rollback extends Error {}

/** The largest body any route reads: file uploads. */
export const MAX_UPLOAD = 200 * 1024 * 1024;
/** Every other request (JSON posts, tokens, mappings) is small. */
export const MAX_JSON = 1024 * 1024;
/** A CSV may only be a few MB of text; anything larger is not a bank export. */
export const MAX_CSV_BYTES = 5 * 1024 * 1024;
/** Trying a mapping sends the sample as base64 inside JSON, next to the mapping itself. */
const MAX_SAMPLE_JSON = Math.ceil(MAX_CSV_BYTES / 3) * 4 + 64 * 1024;
const isSampleTest = (c: Context<Env>) => c.req.method === "POST" && /\/csv-mappings\/test\/?$/.test(c.req.path);
/** The body limit of a request: only `POST /v1/files` and a sample test may be large. */
export const limitOf = (c: Context<Env>) =>
  c.req.method === "POST" && /\/files\/?$/.test(c.req.path) ? MAX_UPLOAD : isSampleTest(c) ? MAX_SAMPLE_JSON : MAX_JSON;

/**
 * Run the rest of the request (`next`) inside a transaction that carries the household and user the
 * auth middleware resolved (RFC 0001 stage 3). Handlers read it with `txOf(c)` and have no other
 * database handle. The transaction commits when the response is not a server error and rolls back
 * when a handler throws or answers 5xx, so a failed request leaves nothing half-written.
 *
 * The request BODY is read in full, and size-limited, BEFORE the transaction opens: a client that
 * uploads slowly or stalls mid-body holds no pooled connection, only its own socket. Handlers then
 * read the body (`c.req.parseBody()`, `c.req.json()`) from the buffered copy. A body over the limit
 * is answered 413 without a database connection having been used.
 *
 * A sample test reads no data, so it gets no transaction: parsing megabytes holds no connection.
 */
export async function inRequest(pool: Sql, c: Context<Env>, next: Next, max = limitOf(c)): Promise<Response | void> {
  const limited = bodyLimit({ maxSize: max, onError: (cx) => cx.json({ error: "too large" }, 413) });
  let refused: Response | void;
  refused = await limited(c as never, async () => {
    if (c.req.raw.body) await c.req.arrayBuffer(); // the whole body, from the network, before any transaction
    if (isSampleTest(c)) return next();
    try {
      await withCtx(pool, { householdId: c.get("householdId"), userId: c.get("userId") }, async (tx) => {
        c.set("tx", tx);
        await next();
        if (c.error || c.res.status >= 500) throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
  return refused;
}
