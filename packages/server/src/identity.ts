import type { Sql } from "@finance/core";
import type { MiddlewareHandler } from "hono";

/**
 * Who a request is, resolved from the headers the web tier sends (RFC 0001, stage 1).
 *
 * The headers are trusted only because the request carries the internal backend token; nothing else
 * in the backend reads them. What a user sees is decided by `household_id` and `private_to` alone
 * (scope.ts); the household's `legacy_owner` is used only to resolve jobs queued with an `owner`
 * payload by an older backend, and is dropped together with the `owner` columns.
 */

/** Hono context variables set by the auth middleware. */
export type Vars = { userId: string; householdId: string };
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

/** Issuers compare equal after dropping one trailing slash; nothing more lenient (no case folding, no scheme changes). */
const sameIssuer = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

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

type Q = Sql; // postgres.js Sql and TransactionSql share the tagged-template call signature

/** The user's household (earliest membership). */
async function household(q: Q, userId: string): Promise<Resolved> {
  const [h] = await q`
    select m.household_id from memberships m join households hh on hh.id = m.household_id
    where m.user_id = ${userId} order by hh.created_at, m.household_id limit 1`;
  if (!h) throw new NoHousehold();
  return { userId, householdId: h.household_id as string };
}

/**
 * Create a household named after the user, with the user as admin. `legacy_owner` is the username
 * when no household carries it yet. If one does (a migrated household that this user did not
 * claim, or a renamed user's old name), the new household gets a suffixed, unguessable owner
 * string instead: a new user never inherits somebody else's data by name.
 */
async function createHousehold(q: Q, userId: string, name: string) {
  let [h] = await q`insert into households (name, legacy_owner) values (${name}, ${name}) on conflict (legacy_owner) do nothing returning id`;
  if (!h) {
    const id = crypto.randomUUID();
    [h] = await q`insert into households (id, name, legacy_owner) values (${id}, ${name}, ${`${name}#${id}`}) returning id`;
  }
  await q`insert into memberships (household_id, user_id, role) values (${h!.id}, ${userId}, 'admin')`;
}

async function attempt(sql: Sql, who: Identity, issuer: string | undefined, log: (m: string) => void): Promise<Resolved> {
  return sql.begin(async (tx) => {
    const q = tx as unknown as Q;
    if (!who.iss || !who.sub) {
      // Legacy header: the user row with that username, created unbound if there is none. Case-sensitive, exact.
      // Concurrent first requests of one username (nothing unique to conflict on) are serialised, or each would create a user.
      await q`select pg_advisory_xact_lock(hashtextextended(${"identity|" + who.username}, 0))`;
      const [u] = await q`select id from users where normalize(username, nfc) = ${who.username} order by created_at, id limit 1`;
      let id = u?.id as string | undefined;
      if (!id) {
        [{ id }] = (await q`insert into users (username) values (${who.username}) returning id`) as unknown as [{ id: string }];
        await createHousehold(q, id, who.username);
      }
      return household(q, id);
    }
    // 1. Known subject.
    const [known] = await q`
      update users set username = ${who.username}, display_name = coalesce(${who.name ?? null}, display_name), last_seen_at = now()
      where oidc_issuer = ${who.iss} and oidc_subject = ${who.sub} returning id`;
    if (known) return household(q, known.id as string);
    // 2. Claim a migrated, unclaimed user by exact username: once, and only for the configured issuer.
    if (issuer && !sameIssuer(who.iss, issuer)) {
      const [unclaimed] = await q`select 1 as x from users where oidc_issuer is null and normalize(username, nfc) = ${who.username} limit 1`;
      if (unclaimed) warnMismatch(log, who, issuer);
    }
    if (issuer && sameIssuer(who.iss, issuer)) {
      const [claimed] = await q`
        update users set oidc_issuer = ${who.iss}, oidc_subject = ${who.sub}, username = ${who.username},
          display_name = coalesce(${who.name ?? null}, display_name), last_seen_at = now()
        where id = (select id from users where oidc_issuer is null and normalize(username, nfc) = ${who.username} order by created_at, id limit 1)
          and oidc_issuer is null
        returning id`;
      if (claimed) return household(q, claimed.id as string);
    }
    // 3. A new user with a household of their own.
    const [u] = await q`insert into users (oidc_issuer, oidc_subject, username, display_name, last_seen_at)
      values (${who.iss}, ${who.sub}, ${who.username}, ${who.name ?? null}, now()) returning id`;
    await createHousehold(q, u!.id as string, who.username);
    return household(q, u!.id as string);
  }) as Promise<Resolved>;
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
    await next();
  };
}
