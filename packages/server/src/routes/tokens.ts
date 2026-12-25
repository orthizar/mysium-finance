import { db, orm, schema, withCtx, type Sql } from "@finance/core";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { ingest, prestore, zipBudget, type Ingested, type IngestInput, type ZipBudget } from "../ingest";
import { asHint } from "../route";
import type { Env } from "../identity";
import { dbOf, txOf, type Ctx } from "../scope";
import { lockReparse } from "../keep-user-data";
import { asWorker } from "../settle";
import { removeTokenEvents } from "./events";

/** Ingest tokens: `mf_` + 32 random bytes, base64url. Only the SHA-256 is stored. */
export function newToken(): string {
  return "mf_" + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

export const hashToken = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/** Fixed-window limiter per key; in memory, so a restart resets it (fine for one user). */
export class RateLimiter {
  private hits = new Map<string, { start: number; n: number }>();
  constructor(
    private max: number,
    private windowMs: number,
  ) {}
  allow(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || now - h.start >= this.windowMs) {
      this.hits.set(key, { start: now, n: 1 });
      return true;
    }
    return ++h.n <= this.max;
  }
}

export const MAX_INGEST = 50 * 1024 * 1024;

export interface Found {
  tokenId: string;
  userId: string;
  householdId: string;
}

export interface TokenDeps {
  /** The token's id, user and household, for a live (not revoked) token with this hash whose user still belongs to its household. */
  find(hash: string): Promise<Found | undefined>;
  touch(tok: Found): Promise<void>;
  ingest(who: Ctx, input: IngestInput, budget: ZipBudget): Promise<Ingested[]>;
}

const { and, desc, eq, isNull, sql: q } = orm;
const { ingestTokens } = schema;

/**
 * The ingest route has no session and so no context yet: the token is looked up by the security
 * definer function `find_ingest_token` (the tokens table is unreadable without a context), and
 * everything after that runs in the token's household and user, like a request of that member.
 */
export function sqlDeps(pool: Sql): TokenDeps {
  return {
    async find(hash) {
      // The function's membership join makes a token die with the person's place in the household.
      const [r] = await pool`select token_id, user_id, household_id from find_ingest_token(${hash})`;
      return r ? { tokenId: r.token_id as string, userId: r.user_id as string, householdId: r.household_id as string } : undefined;
    },
    async touch(tok) {
      await withCtx(pool, { householdId: tok.householdId, userId: tok.userId }, (tx) => db(tx).update(ingestTokens).set({ lastUsedAt: q`now()` }).where(eq(ingestTokens.id, tok.tokenId)));
    },
    async ingest(who, input, budget) {
      await prestore(input.name, input.bytes, { ...budget }); // the store first, holding no connection
      return withCtx(pool, who, (tx) => ingest(tx, who, input, budget));
    },
  };
}

export function summarise(results: Ingested[]) {
  const queued = results.filter((r) => r.id).length;
  const duplicate = results.filter((r) => r.duplicate).length;
  const skipped = results.filter((r) => r.skipped).length;
  const parts = [`${queued} queued`];
  if (duplicate) parts.push(`${duplicate} already uploaded`);
  if (skipped) parts.push(`${skipped} skipped`);
  return { queued, duplicate, skipped, message: `Mysium Finance: ${parts.join(", ")}` };
}

const fail = (error: string, message: string) => ({ error, message: `Mysium Finance: ${message}` });

/**
 * The one route the reverse proxy sends to the backend directly: `POST /api/ingest`,
 * authenticated by an ingest token instead of the web session.
 */
export function ingestRoute(deps: TokenDeps, limiter = new RateLimiter(60, 10 * 60_000)) {
  const app = new Hono<{ Variables: { tok: Found } }>();
  // Before anything reads the body: a caller without a live token costs no buffering.
  const authorise = createMiddleware<{ Variables: { tok: Found } }>(async (c, next) => {
    const m = /^Bearer\s+(\S+)$/.exec(c.req.header("authorization") ?? "");
    const tok = m ? await deps.find(hashToken(m[1]!)) : undefined;
    if (!tok) return c.json(fail("unauthorized", "token missing or revoked"), 401);
    if (!limiter.allow(tok.tokenId)) return c.json(fail("rate limited", "too many uploads, try again later"), 429);
    c.set("tok", tok);
    await next();
  });
  // A body without a content-length is cut off while it is read, not after.
  const tooLarge = (c: Context) => c.json(fail("too large", "upload larger than 50 MB"), 413);
  app.post("/api/ingest", authorise, bodyLimit({ maxSize: MAX_INGEST + 1024 * 1024, onError: tooLarge }), async (c) => {
    const tok = c.get("tok");
    const body = await c.req.parseBody({ all: true });
    const files = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File);
    if (!files.length) return c.json(fail("no file", "nothing to upload"), 400);
    if (files.reduce((a, f) => a + f.size, 0) > MAX_INGEST) return tooLarge(c);
    const hint = asHint(body.hint);
    const results: Ingested[] = [];
    const budget = zipBudget();
    for (const f of files) {
      const input: IngestInput = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), source: "share", hint };
      results.push(...(await deps.ingest({ householdId: tok.householdId, userId: tok.userId }, input, budget)));
    }
    await deps.touch(tok);
    return c.json(summarise(results));
  });
  return app;
}

/** Token management for the Settings page; mounted under /v1, so the household and user are already set. A token is personal: a member lists and revokes their own. */
export function tokenRoutes() {
  const app = new Hono<Env>();
  app.get("/tokens", async (c) => {
    const rows = await dbOf(c)
      .select({ id: ingestTokens.id, name: ingestTokens.name, scope: ingestTokens.scope, created_at: ingestTokens.createdAt, last_used_at: ingestTokens.lastUsedAt })
      .from(ingestTokens)
      .where(and(eq(ingestTokens.householdId, c.get("householdId")), eq(ingestTokens.userId, c.get("userId")), isNull(ingestTokens.revokedAt)))
      .orderBy(desc(ingestTokens.createdAt));
    return c.json({ tokens: rows });
  });
  app.post("/tokens", async (c) => {
    const body = await c.req.json<{ name?: string; scope?: string }>().catch(() => ({}) as { name?: string; scope?: string });
    const scope = body.scope ?? "upload";
    if (scope !== "upload" && scope !== "events") return c.json({ error: "scope must be upload or events", code: "invalid" }, 400);
    const label = (body.name ?? "").trim().slice(0, 60) || "iPhone";
    const token = newToken();
    const [row] = await dbOf(c)
      .insert(ingestTokens)
      .values({ userId: c.get("userId"), householdId: c.get("householdId"), name: label, scope, tokenHash: hashToken(token) })
      .returning({ id: ingestTokens.id, name: ingestTokens.name, scope: ingestTokens.scope, created_at: ingestTokens.createdAt });
    return c.json({ ...row, token }, 201);
  });
  /** Revoke; `?remove=1` also deletes everything an events token created. */
  app.delete("/tokens/:id", async (c) => {
    // Before the token row, as recording an event does: it holds this lock while it touches the token.
    const remove = c.req.query("remove") === "1";
    if (remove) await lockReparse(dbOf(c), c.get("householdId"));
    const r = await dbOf(c)
      .update(ingestTokens)
      .set({ revokedAt: q`now()` })
      .where(and(eq(ingestTokens.id, c.req.param("id")), eq(ingestTokens.householdId, c.get("householdId")), eq(ingestTokens.userId, c.get("userId")), isNull(ingestTokens.revokedAt)))
      .returning({ id: ingestTokens.id });
    if (!r.length) return c.json({ error: "not found" }, 404);
    if (remove) await asWorker(txOf(c), c.get("householdId"), c.get("userId"), (tx) => removeTokenEvents(tx, c.get("householdId"), c.get("userId"), r[0]!.id));
    return c.json({ revoked: true });
  });
  return app;
}
