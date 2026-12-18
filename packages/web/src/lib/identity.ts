/**
 * Pure identity helpers: no NextAuth, no Next, no I/O, so they can be unit-tested.
 * SERVER-ONLY: never import this from a client component (test/identity.test.ts enforces it).
 */

export type Identity = { iss: string; sub: string; username: string; name?: string };

/** Invisible, bidirectional and control characters: never part of a username or display name (the backend refuses the same set). */
const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const canon = (v: string) => v.trim().normalize("NFC");

/**
 * May this profile sign in? `allowedList` is the raw FINANCE_ALLOWED_USERS value. An entry
 * starting with `sub:` matches only the subject (`sub:` plus the subject); every other entry
 * matches only the username, after trim and NFC on both sides (as the backend compares). A
 * username can therefore never satisfy a `sub:` entry, however it is spelled. Empty entries are
 * ignored; an empty list admits nobody. A profile without a subject or a username is always
 * refused (the subject is the key, the username only a label).
 */
export function isAllowed(allowedList: string | undefined, username: string, sub: string): boolean {
  if (!sub.trim() || !username.trim()) return false;
  const name = canon(username);
  const allowed = (allowedList ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.some((entry) => (entry.startsWith("sub:") ? entry === `sub:${sub}` : canon(entry) === name));
}

/** Printable ASCII only: no CR/LF, no control characters, no non-latin1 that fetch would reject. */
const SAFE = /^[\x20-\x7e]+$/;
const MAX = 255;
const safe = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= MAX && SAFE.test(v);

/** Non-empty text whose percent-encoded form is a valid header value (printable ASCII, 1..255). */
const enc = (v: unknown): string | null => {
  if (typeof v !== "string" || v.trim() === "" || INVISIBLE.test(v)) return null;
  let e: string;
  try {
    e = encodeURIComponent(v); // throws on lone surrogates
  } catch {
    return null;
  }
  return safe(e) ? e : null;
};

/**
 * The identity headers the backend trusts (together with the internal token). Returns null when
 * iss, sub or username is missing or odd: the caller answers 401 instead of forwarding it.
 * Contract: x-finance-iss and x-finance-sub are plain printable ASCII (OIDC limits them to it).
 * x-finance-username, x-finance-name and the legacy x-finance-user are percent-encoded with
 * encodeURIComponent so non-ASCII names pass and CR/LF can never appear raw; the backend
 * decodes with decodeURIComponent and answers 401 on invalid encoding. The encoded value must
 * be 1..255 characters. The display name is optional: if it cannot be sent it is left out.
 * `x-finance-user` is the legacy header, kept for one release.
 */
export function identityHeaders(id: Partial<Identity> | undefined | null): Record<string, string> | null {
  if (!id || !safe(id.iss) || !safe(id.sub)) return null;
  const username = enc(id.username);
  if (!username) return null;
  const h: Record<string, string> = {
    "x-finance-iss": id.iss,
    "x-finance-sub": id.sub,
    "x-finance-username": username,
    "x-finance-user": username,
  };
  const name = enc(id.name);
  if (name) h["x-finance-name"] = name;
  return h;
}
