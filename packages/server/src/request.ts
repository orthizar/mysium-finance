import { withCtx, type Sql } from "@finance/core";
import type { Context, Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Env } from "./identity";
import { MAX_CSV_BYTES } from "./csv-job";
export { MAX_CSV_BYTES };
import { prestore, zipBudget } from "./ingest";

class Rollback extends Error {}

/** The largest body any route reads: file uploads. */
export const MAX_UPLOAD = 200 * 1024 * 1024;
/** Every other request (JSON posts, tokens, mappings) is small. */
export const MAX_JSON = 1024 * 1024;
const isUpload = (c: Context<Env>) => c.req.method === "POST" && /\/files\/?$/.test(c.req.path);
/** Trying a mapping sends the sample as base64 inside JSON, next to the mapping itself. */
const MAX_SAMPLE_JSON = Math.ceil(MAX_CSV_BYTES / 3) * 4 + 64 * 1024;
const isSampleTest = (c: Context<Env>) => c.req.method === "POST" && /\/csv-mappings\/test\/?$/.test(c.req.path);
/** The body limit of a request: only `POST /v1/files` and a sample test may be large. */
export const limitOf = (c: Context<Env>) => (isUpload(c) ? MAX_UPLOAD : isSampleTest(c) ? MAX_SAMPLE_JSON : MAX_JSON);
/** The files of a multipart upload. */
export const uploadsOf = async (c: Context<Env>) => ([] as unknown[]).concat((await c.req.parseBody({ all: true })).file ?? []).filter((f): f is File => f instanceof File);

/**
 * Run the rest of the request (`next`) inside a transaction that carries the household and user the
 * auth middleware resolved (RFC 0001 stage 3). Handlers read it with `txOf(c)` and have no other
 * database handle. The transaction commits when the response is not a server error and rolls back
 * when a handler throws or answers 5xx, so a failed request leaves nothing half-written.
 *
 * The request BODY is read in full, and size-limited, BEFORE the transaction opens: a client that
 * uploads slowly or stalls mid-body holds no pooled connection, only its own socket. Handlers then
 * read the body (`c.req.parseBody()`, `c.req.json()`) from the buffered copy. A body over the limit
 * is answered 413 without a database connection having been used. For the same reason an upload's
 * originals are written to the store before the transaction opens (`prestore`).
 *
 * A sample test reads no data, so it gets no transaction: parsing megabytes holds no connection.
 */
export async function inRequest(pool: Sql, c: Context<Env>, next: Next, max = limitOf(c)): Promise<Response | void> {
  const limited = bodyLimit({ maxSize: max, onError: (cx) => cx.json({ error: "too large" }, 413) });
  let refused: Response | void;
  refused = await limited(c as never, async () => {
    if (c.req.raw.body) await c.req.arrayBuffer(); // the whole body, from the network, before any transaction
    if (isSampleTest(c)) return next();
    if (isUpload(c)) {
      const budget = zipBudget(); // as the handler's: what it will refuse to unpack is not unpacked here either
      for (const f of await uploadsOf(c)) await prestore(f.name, new Uint8Array(await f.arrayBuffer()), budget);
    }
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
