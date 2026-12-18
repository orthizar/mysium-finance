import { db, orm, schema, type Sql } from "@finance/core";
import { Hono } from "hono";
import { ingest, type Ingested } from "../ingest";
import type { Env } from "../identity";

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
const ACCEPT = /\.(pdf|zip|csv|jpe?g|png|heic|webp)$/i;

export interface TokenDeps {
  /** The token's id, owner string, user and household, for a live (not revoked) token with this hash. */
  find(hash: string): Promise<{ id: string; owner: string; userId: string | null; householdId: string } | undefined>;
  touch(id: string): Promise<void>;
  ingest(who: { owner: string; householdId: string }, name: string, bytes: Uint8Array): Promise<Ingested[]>;
}

const { and, desc, eq, isNull, sql: q } = orm;
const { households, ingestTokens } = schema;

export function sqlDeps(sql: Sql): TokenDeps {
  return {
    async find(hash) {
      const [r] = await db(sql)
        .select({ id: ingestTokens.id, owner: ingestTokens.owner, userId: ingestTokens.userId, householdId: ingestTokens.householdId })
        .from(ingestTokens)
        .where(and(eq(ingestTokens.tokenHash, hash), isNull(ingestTokens.revokedAt)));
      if (!r) return undefined;
      // A token written by a backend older than migration 007 has no household yet: its owner's household is the one that carries that owner string.
      const householdId = r.householdId ?? (await db(sql).select({ id: households.id }).from(households).where(eq(households.legacyOwner, r.owner)))[0]?.id;
      return householdId ? { ...r, householdId } : undefined;
    },
    async touch(id) {
      await db(sql).update(ingestTokens).set({ lastUsedAt: q`now()` }).where(eq(ingestTokens.id, id));
    },
    ingest: (who, name, bytes) => ingest(sql, who, name, bytes),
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
  const app = new Hono();
  app.post("/api/ingest", async (c) => {
    const m = /^Bearer\s+(\S+)$/.exec(c.req.header("authorization") ?? "");
    const tok = m ? await deps.find(hashToken(m[1]!)) : undefined;
    if (!tok) return c.json(fail("unauthorized", "token missing or revoked"), 401);
    if (!limiter.allow(tok.id)) return c.json(fail("rate limited", "too many uploads, try again later"), 429);
    if (Number(c.req.header("content-length") ?? 0) > MAX_INGEST + 1024 * 1024)
      return c.json(fail("too large", "upload larger than 50 MB"), 413);
    const body = await c.req.parseBody({ all: true });
    const files = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File);
    if (!files.length) return c.json(fail("no file", "nothing to upload"), 400);
    if (files.reduce((a, f) => a + f.size, 0) > MAX_INGEST) return c.json(fail("too large", "upload larger than 50 MB"), 413);
    const results: Ingested[] = [];
    for (const f of files) {
      if (!ACCEPT.test(f.name)) {
        results.push({ name: f.name, skipped: "not a PDF, image or ZIP" });
        continue;
      }
      results.push(...(await deps.ingest({ owner: tok.owner, householdId: tok.householdId }, f.name, new Uint8Array(await f.arrayBuffer()))));
    }
    await deps.touch(tok.id);
    return c.json(summarise(results));
  });
  return app;
}

/** Token management for the Settings page; mounted under /v1, so the owner is already set. */
export function tokenRoutes(sql: Sql) {
  const app = new Hono<Env>();
  app.get("/tokens", async (c) => {
    const rows = await db(sql)
      .select({ id: ingestTokens.id, name: ingestTokens.name, created_at: ingestTokens.createdAt, last_used_at: ingestTokens.lastUsedAt })
      .from(ingestTokens)
      .where(and(eq(ingestTokens.owner, c.get("owner")), isNull(ingestTokens.revokedAt)))
      .orderBy(desc(ingestTokens.createdAt));
    return c.json({ tokens: rows });
  });
  app.post("/tokens", async (c) => {
    const body = await c.req.json<{ name?: string }>().catch(() => ({}) as { name?: string });
    const label = (body.name ?? "").trim().slice(0, 60) || "iPhone";
    const token = newToken();
    const [row] = await db(sql)
      .insert(ingestTokens)
      .values({ owner: c.get("owner"), userId: c.get("userId"), householdId: c.get("householdId"), name: label, tokenHash: hashToken(token) })
      .returning({ id: ingestTokens.id, name: ingestTokens.name, created_at: ingestTokens.createdAt });
    return c.json({ ...row, token }, 201);
  });
  app.delete("/tokens/:id", async (c) => {
    const r = await db(sql)
      .update(ingestTokens)
      .set({ revokedAt: q`now()` })
      .where(and(eq(ingestTokens.id, c.req.param("id")), eq(ingestTokens.owner, c.get("owner")), isNull(ingestTokens.revokedAt)))
      .returning({ id: ingestTokens.id });
    return r.length ? c.json({ revoked: true }) : c.json({ error: "not found" }, 404);
  });
  return app;
}
