/**
 * Pure identity helpers: no NextAuth, no Next, no I/O, so they can be unit-tested.
 * SERVER-ONLY: never import this from a client component (test/identity.test.ts enforces it).
 */

export type Identity = { iss: string; sub: string; username: string; name?: string };

/**
 * May this profile sign in? `allowedList` is the raw FINANCE_ALLOWED_USERS value. An entry
 * matches when it equals the username, or `sub:` plus the subject. Entries are trimmed, empty
 * ones ignored; an empty list admits nobody. A profile without a subject or a username is
 * always refused (the subject is the key, the username only a label).
 */
export function isAllowed(allowedList: string | undefined, username: string, sub: string): boolean {
  if (!sub.trim() || !username.trim()) return false;
  const allowed = (allowedList ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.some((entry) => entry === username || entry === `sub:${sub}`);
}

/** Printable ASCII only: no CR/LF, no control characters, no non-latin1 that fetch would reject. */
const SAFE = /^[\x20-\x7e]+$/;
const MAX = 255;
const safe = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= MAX && SAFE.test(v);

/**
 * The identity headers the backend trusts (together with the internal token). Returns null when
 * iss, sub or username is missing or odd: the caller answers 401 instead of forwarding it.
 * The display name is optional: if it is not safe printable ASCII it is left out, never forwarded.
 * `x-finance-user` is the legacy header, kept for one release.
 */
export function identityHeaders(id: Partial<Identity> | undefined | null): Record<string, string> | null {
  if (!id || !safe(id.iss) || !safe(id.sub) || !safe(id.username)) return null;
  const h: Record<string, string> = {
    "x-finance-iss": id.iss,
    "x-finance-sub": id.sub,
    "x-finance-username": id.username,
    "x-finance-user": id.username,
  };
  if (safe(id.name)) h["x-finance-name"] = id.name;
  return h;
}
