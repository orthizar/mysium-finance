import { expect, test } from "bun:test";
import { identityFromHeaders, requiredIssuer } from "./identity";

const from = (h: Record<string, string>) => identityFromHeaders((n) => h[n]);
const base = { "x-finance-iss": "https://idp.example/", "x-finance-sub": "sub-1", "x-finance-username": "anna" };

test("iss, sub and username make an identity; the name is optional", () => {
  expect(from(base)).toEqual({ iss: "https://idp.example/", sub: "sub-1", username: "anna", name: undefined });
  expect(from({ ...base, "x-finance-name": encodeURIComponent("Anna Muster") })?.name).toBe("Anna Muster");
});

test("a missing or undecodable name is ignored, not an error", () => {
  expect(from({ ...base, "x-finance-name": "%E0%A4%A" })?.name).toBeUndefined();
  expect(from({ ...base, "x-finance-name": "a%0Ab" })?.name).toBeUndefined();
  expect(from({ ...base, "x-finance-name": "x".repeat(256) })?.name).toBeUndefined();
});

test("non-ASCII usernames arrive percent-encoded; composed and decomposed forms are the same username", () => {
  const composed = from({ ...base, "x-finance-username": encodeURIComponent("müller") })!;
  const decomposed = from({ ...base, "x-finance-username": encodeURIComponent("müller") })!;
  expect(composed.username).toBe("müller");
  expect(decomposed.username).toBe("müller");
});

test("the username is trimmed but never case-folded", () => {
  expect(from({ ...base, "x-finance-username": "%20Anna%20" })?.username).toBe("Anna");
});

test("invalid percent-encoding in the username is a 401", () => {
  for (const bad of ["%", "%E0%A4%A", "%ZZ", "a%"]) expect(from({ ...base, "x-finance-username": bad })).toBeUndefined();
});

test("empty, whitespace-only and control characters are refused (CR, LF, NUL, DEL, C1, line separators)", () => {
  for (const bad of ["", "   ", "%20%20", "a%0Ab", "a%0Db", "a%00b", "a%7Fb", "a%C2%85b", "a%E2%80%A8b", "%09"]) {
    expect({ bad, id: from({ ...base, "x-finance-username": bad }) }).toEqual({ bad, id: undefined });
  }
  // iss and sub are taken exactly: no controls, no surrounding whitespace, never empty.
  for (const k of ["x-finance-iss", "x-finance-sub"]) for (const bad of ["", " ", " x", "x ", "a\nb", "a\u0000b"]) expect(from({ ...base, [k]: bad })).toBeUndefined();
});

test("the limit is 255 characters", () => {
  expect(from({ ...base, "x-finance-username": "a".repeat(255) })?.username).toHaveLength(255);
  expect(from({ ...base, "x-finance-username": "a".repeat(256) })).toBeUndefined();
  expect(from({ ...base, "x-finance-sub": "s".repeat(255) })).toBeDefined();
  expect(from({ ...base, "x-finance-sub": "s".repeat(256) })).toBeUndefined();
  expect(from({ ...base, "x-finance-iss": "i".repeat(256) })).toBeUndefined();
});

test("iss without sub (or the reverse) is refused and never falls back to the legacy header", () => {
  const { "x-finance-sub": _s, ...noSub } = base;
  expect(from({ ...noSub, "x-finance-user": "anna" })).toBeUndefined();
  const { "x-finance-iss": _i, ...noIss } = base;
  expect(from({ ...noIss, "x-finance-user": "anna" })).toBeUndefined();
  expect(from({ "x-finance-username": "anna" })).toBeUndefined(); // username alone is not an identity
});

test("the legacy x-finance-user header is accepted without iss and sub", () => {
  expect(from({ "x-finance-user": "anna" })).toEqual({ username: "anna" });
  expect(from({ "x-finance-user": "m%C3%BCller" })).toEqual({ username: "müller" });
  expect(from({ "x-finance-user": "mu%CC%88ller" })).toEqual({ username: "müller" });
  // A legacy caller may send a literal percent sign: a malformed escape is taken as written.
  expect(from({ "x-finance-user": "50%" })).toEqual({ username: "50%" });
  expect(from({ "x-finance-user": "" })).toBeUndefined();
  expect(from({ "x-finance-user": "a%0Ab" })).toBeUndefined();
  expect(from({ "x-finance-user": "a\nb" })).toBeUndefined();
  expect(from({ "x-finance-user": "a".repeat(256) })).toBeUndefined();
  expect(from({})).toBeUndefined();
});

test("the backend refuses to start without OIDC_ISSUER", () => {
  for (const bad of [undefined, "", "   "]) expect(() => requiredIssuer(bad)).toThrow(/OIDC_ISSUER/);
  expect(requiredIssuer("https://idp.example/")).toBe("https://idp.example/");
});

test("invisible and bidirectional characters are refused in usernames, and dropped from display names", () => {
  const classes = ["\u200B", "\u200C", "\u200D", "\u200E", "\u200F", "\u202A", "\u202E", "\u2060", "\u2064", "\u2066", "\u2069", "\uFEFF", "\u0001", "\u0085", "\u2028"];
  for (const c of classes) {
    const bad = encodeURIComponent("ann" + c + "a");
    expect({ c, id: from({ ...base, "x-finance-username": bad }) }).toEqual({ c, id: undefined });
    expect({ c, id: from({ "x-finance-user": bad }) }).toEqual({ c, id: undefined });
    expect({ c, name: from({ ...base, "x-finance-name": bad })?.name }).toEqual({ c, name: undefined });
  }
});
