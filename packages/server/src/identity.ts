import type { Scoped, Sql } from "@finance/core";
import type { MiddlewareHandler } from "hono";
import { inRequest } from "./request";

/**
 * Who a request is, resolved from the headers the web tier sends (RFC 0001, stage 1).
 *
 * The headers are trusted only because the request carries the internal backend token; nothing else
 * in the backend reads them. What a user sees is decided by `household_id` and `private_to` alone
 * (scope.ts); the household's `legacy_owner` is used only to resolve jobs queued with an `owner`
 * payload by an older backend, and is dropped together with the `owner` columns.
 */

/** Hono context variables set by the auth middleware. */
export type Vars = { userId: string; householdId: string; /** The request's transaction, household context set (request.ts): the only database handle a handler has. */ tx: Scoped };
export type Env = { Variables: Vars };

export interface Identity {
  /** OIDC issuer and subject; absent for the legacy `x-finance-user` header, which binds nothing. */
  iss?: string;
  sub?: string;
  /** NFC-normalised, trimmed. Display and claim only, never a key. */
  username: string;
  name?: string;
}

export interface Resolved {
  userId: string;
  householdId: string;
}

const MAX = 255;
// Control characters (C0, DEL, C1), invisible and bidirectional format characters (zero-width, U+200B-U+200F, U+202A-U+202E, U+2060-U+2064, U+2066-U+2069, U+FEFF) and the line/paragraph separators.
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/** A header value that must be taken exactly: no surrounding whitespace, no controls, 1..255 chars. */
function exact(v: string | undefined): string | undefined {
  if (v === undefined || v === "" || v !== v.trim() || v.length > MAX || CONTROL.test(v)) return undefined;
  return v;
}

/** Percent-decode, trim, NFC-normalise and validate a username. `lenient`: a malformed escape is taken literally (legacy header only). */
function username(raw: string | undefined, lenient: boolean): string | undefined {
  if (raw === undefined) return undefined;
  let v: string;
  try {
    v = decodeURIComponent(raw);
  } catch {
    if (!lenient) return undefined;
    v = raw;
  }
  v = v.trim().normalize("NFC");
  if (!v || v.length > MAX || CONTROL.test(v)) return undefined;
  return v;
}

/** The identity a request claims, or undefined (401). `get` reads a request header. */
export function identityFromHeaders(get: (name: string) => string | undefined): Identity | undefined {
  const iss = get("x-finance-iss");
  const sub = get("x-finance-sub");
  if (iss !== undefined || sub !== undefined) {
    const i = exact(iss);
    const s = exact(sub);
    const u = username(get("x-finance-username"), false);
    if (!i || !s || !u) return undefined;
    // The display name is optional: anything wrong with it is dropped, never an error.
    let name: string | undefined;
    const rawName = get("x-finance-name");
    if (rawName !== undefined) {
      try {
        const n = decodeURIComponent(rawName).trim().normalize("NFC");
        if (n && n.length <= MAX && !CONTROL.test(n)) name = n;
      } catch {
        /* ignored */
      }
    }
    return { iss: i, sub: s, username: u, name };
  }
  // Legacy (removed next release): username only, resolves a user row without binding anything.
  const legacy = username(get("x-finance-user"), true);
  return legacy ? { username: legacy } : undefined;
}

/**
 * The issuer migrated users may be claimed under. The backend refuses to start without it: with no
 * known issuer nothing could be claimed, and every migrated user would silently get an empty household.
 */
export function requiredIssuer(env: string | undefined): string {
  const v = env?.trim();
  if (!v) throw new Error("OIDC_ISSUER is not set: the backend needs it to claim migrated users by their issuer (set it to the same value as the web service)");
  return v;
}

const warned = new Set<string>();
/** One warning per process per (username, issuer): a migrated user stays unclaimed because the issuer differs. */
function warnMismatch(log: (m: string) => void, who: Identity, configured: string) {
  const key = JSON.stringify([who.username, who.iss]);
  if (warned.has(key) || warned.size >= 1000) return;
  warned.add(key);
  log(`[identity] not claiming the migrated user ${JSON.stringify(who.username)}: token issuer ${JSON.stringify(who.iss)} differs from the configured OIDC_ISSUER ${JSON.stringify(configured)}; the sign-in gets a new, empty household. Fix OIDC_ISSUER if both name the same provider.`);
}

const UNIQUE_VIOLATION = "23505";
const isConflict = (e: unknown) => (e as { code?: string })?.code === UNIQUE_VIOLATION;

/** A user who belongs to no household has no scope: the middleware answers 401, no handler runs. */
export class NoHousehold extends Error {
  constructor() {
    super("user has no household");
  }
}

/**
 * One attempt, in one transaction. The steps (known subject, claim a migrated user once, a new
 * user with a household) run in the `resolve_identity` security definer function (migration 009):
 * they happen before any context exists, and finance_app cannot read the identity tables itself.
 */
async function attempt(sql: Sql, who: Identity, issuer: string | undefined, log: (m: string) => void): Promise<Resolved> {
  const [r] = await sql.begin((tx) => tx`
    select user_id, household_id, mismatch from resolve_identity(${who.iss ?? null}, ${who.sub ?? null}, ${who.username}, ${who.name ?? null}, ${issuer ?? null})`);
  if (!r) throw new NoHousehold();
  if (r.mismatch && issuer) warnMismatch(log, who, issuer);
  if (!r.household_id) throw new NoHousehold();
  return { userId: r.user_id as string, householdId: r.household_id as string };
}

/**
 * Resolve (and on first sight create or claim) the user, in one transaction. Races end in a unique
 * violation that rolls the transaction back; the retry then finds the winner's row (step 1) or
 * claims nothing and creates its own.
 */
export async function resolveIdentity(sql: Sql, who: Identity, issuer = process.env.OIDC_ISSUER, log: (m: string) => void = console.warn): Promise<Resolved> {
  const configured = issuer?.trim() ? issuer.trim() : undefined;
  for (let i = 0; ; i++) {
    try {
      return await attempt(sql, who, configured, log);
    } catch (e) {
      if (!isConflict(e) || i >= 4) throw e;
    }
  }
}

/** The /v1 guard: the internal bearer token, then the identity headers. 401 on anything missing or malformed. */
export function authMiddleware(sql: Sql, internalToken: string, issuer?: string): MiddlewareHandler<Env> {
  return async (c, next) => {
    if ((c.req.header("authorization") ?? "") !== `Bearer ${internalToken}`) return c.json({ error: "unauthorized" }, 401);
    const who = identityFromHeaders((n) => c.req.header(n));
    if (!who) return c.json({ error: "unauthorized" }, 401);
    let r: Resolved;
    try {
      r = await resolveIdentity(sql, who, issuer ?? process.env.OIDC_ISSUER);
    } catch (e) {
      if (e instanceof NoHousehold) return c.json({ error: "unauthorized" }, 401);
      throw e;
    }
    if (!r.userId || !r.householdId) return c.json({ error: "unauthorized" }, 401);
    c.set("userId", r.userId);
    c.set("householdId", r.householdId);
    return inRequest(sql, c, next);
  };
}
