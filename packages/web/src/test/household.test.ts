import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isSignedOut } from "../lib/call";
import { sameOriginAllowed } from "../lib/csrf";
import {
  CODES,
  ContractError,
  errorMessage,
  isPrivate,
  kindLabel,
  maskNumber,
  memberActions,
  numberLabel,
  parseAccounts,
  parseHousehold,
  privacyAction,
  type Household,
} from "../lib/household";

const member = (o: Record<string, unknown> = {}) => ({ userId: "u1", username: "anna", displayName: null, role: "admin", isMe: true, ...o });
const off = { enabled: false, mine: false, provider: null };
const account = (o: Record<string, unknown> = {}) => ({
  id: "a1",
  number: "CH9300762011623852957",
  kind: "account",
  private: false,
  mine: false,
  canMakePrivate: true,
  canMakeShared: false,
  transactionCount: 3,
  currency: "CHF",
  ...o,
});

describe("response validation", () => {
  test("accepts the contract", () => {
    const h = parseHousehold({ id: "h", name: "Muster", role: "admin", members: [member(), member({ userId: "u2", username: "bob", displayName: "Bob", role: "member", isMe: false })], inference: off });
    expect(h.members).toHaveLength(2);
    expect(h.members[1]!.displayName).toBe("Bob");
    expect(parseAccounts({ accounts: [account()] })[0]!.transactionCount).toBe(3);
  });
  test("the inference opt-in and provider", () => {
    const base = { id: "h", name: "n", role: "admin", members: [member()] };
    const provider = { name: "ollama", destination: "ollama:11434", model: "m", visionModel: null };
    expect(parseHousehold({ ...base, inference: { enabled: true, mine: false, provider } }).inference).toEqual({ enabled: true, mine: false, provider });
    for (const inference of [undefined, {}, { enabled: "yes", provider: null }, { enabled: true, mine: true }, { enabled: true, provider: null }, { enabled: true, mine: true, provider: { name: "ollama" } }]) {
      expect(() => parseHousehold({ ...base, inference })).toThrow(ContractError);
    }
  });
  test("rejects wrong shapes and values", () => {
    for (const bad of [null, [], "x", {}, { id: "h", name: "n", role: "owner", members: [] }, { id: "h", name: "n", role: "admin", members: [member({ role: "root" })] }, { id: "h", name: "n", role: "admin", members: [member({ isMe: "yes" })] }, { id: 1, name: "n", role: "admin", members: [] }]) {
      expect(() => parseHousehold(bad)).toThrow(ContractError);
    }
    for (const bad of [null, {}, { accounts: {} }, { accounts: [account({ private: "no" })] }, { accounts: [account({ transactionCount: -1 })] }, { accounts: [account({ transactionCount: 1.5 })] }, { accounts: [account({ id: undefined })] }]) {
      expect(() => parseAccounts(bad)).toThrow(ContractError);
    }
  });
  test("private is additive: missing or odd counts as shared", () => {
    expect(isPrivate({})).toBe(false);
    expect(isPrivate({ private: "true" })).toBe(false);
    expect(isPrivate({ private: true })).toBe(true);
  });
});

describe("masking", () => {
  test("keeps first and last four characters, whatever the spacing", () => {
    const m = maskNumber("CH9300762011623852957");
    expect(m.startsWith("CH93 ")).toBe(true);
    expect(m.endsWith(" 2957")).toBe(true);
    expect(m).not.toContain("0076");
    expect(maskNumber("CH93 0076 2011 6238 5295 7")).toBe(m);
  });
  test("short numbers are shown as they are", () => {
    expect(maskNumber("1234 5678")).toBe("12345678");
  });
  test("spoken label gives only the last four", () => {
    expect(numberLabel("CH9300762011623852957")).toBe("ending 2 9 5 7");
  });
});

describe("which actions are allowed", () => {
  const h = (members: ReturnType<typeof member>[], role: "admin" | "member"): Household => ({ id: "h", name: "n", role, inference: off, members: members.map((m) => ({ ...m, role: m.role as "admin" | "member" })) });
  test("privacy toggle follows the flags", () => {
    expect(privacyAction({ private: false, canMakePrivate: true, canMakeShared: false })).toBe("make-private");
    expect(privacyAction({ private: true, canMakePrivate: false, canMakeShared: true })).toBe("make-shared");
    expect(privacyAction({ private: false, canMakePrivate: false, canMakeShared: false })).toBeNull();
    expect(privacyAction({ private: true, canMakePrivate: false, canMakeShared: false })).toBeNull();
    expect(privacyAction({ private: true, canMakePrivate: true, canMakeShared: false })).toBeNull(); // no make-shared flag: no button
  });
  test("an admin manages others but not the last admin, and cannot remove themselves", () => {
    const me = member();
    const bob = member({ userId: "u2", username: "bob", role: "member", isMe: false });
    const hh = h([me, bob], "admin");
    expect(memberActions(hh, bob)).toMatchObject({ canChangeRole: true, canRemove: true, canLeave: false });
    expect(memberActions(hh, hh.members[0]!)).toMatchObject({ canChangeRole: false, canRemove: false, canLeave: false });
    expect(memberActions(hh, hh.members[0]!).note).toContain("only admin");
  });
  test("a second admin lets an admin leave", () => {
    const hh = h([member(), member({ userId: "u2", username: "bob", isMe: false })], "admin");
    expect(memberActions(hh, hh.members[0]!).canLeave).toBe(true);
  });
  test("a member can only leave", () => {
    const hh = h([member({ userId: "u2", username: "bob", isMe: false }), member({ userId: "u3", username: "eve", role: "member" })], "member");
    expect(memberActions(hh, hh.members[0]!)).toMatchObject({ canChangeRole: false, canRemove: false, canLeave: false });
    expect(memberActions(hh, hh.members[1]!)).toMatchObject({ canLeave: true, canRemove: false });
  });
});

describe("error messages", () => {
  test("codes decide the message, whatever the status", () => {
    expect(errorMessage("add", 404, "unknown_user")).toContain("signed in");
    expect(errorMessage("add", 409, "other_household")).toContain("another household");
    expect(errorMessage("add", 409, "already_member")).toContain("already a member");
    expect(errorMessage("remove", 409, "last_admin")).toContain("at least one admin");
    expect(errorMessage("role", 403, "not_admin")).toContain("admin");
    expect(errorMessage("privacy", 409, "no_change")).toContain("Nothing changed");
    expect(errorMessage("add", 500, "other_household")).toContain("another household");
  });
  test("without a known code it falls back to the status; network failure is its own message", () => {
    expect(errorMessage("add", 404)).toContain("signed in");
    expect(errorMessage("add", 404, "weird")).toContain("signed in");
    expect(errorMessage("add", null)).toContain("Could not reach");
  });
  test("server text is never echoed", () => {
    expect(errorMessage("add", 409, "secret-name is in household X")).not.toContain("secret-name");
  });
  test("every operation, status and code gives plain text", () => {
    for (const op of ["add", "role", "remove", "leave", "privacy"] as const)
      for (const s of [null, 400, 401, 403, 404, 409, 500]) for (const c of [undefined, ...CODES]) expect(errorMessage(op, s, c).length).toBeGreaterThan(10);
  });
});

describe("account kinds", () => {
  test("labels", () => {
    expect(kindLabel("account")).toBe("Bank account");
    expect(kindLabel("card")).toBe("Credit card");
    expect(kindLabel("other")).toBe("Other");
  });
});

describe("browser boundary for the household pages", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : [];
    });
  const root = join(import.meta.dir, "..");
  const client = files(root).filter((f) => /^\s*["']use client["']/m.test(readFileSync(f, "utf8")));
  test("client components never import api/auth/identity or touch the environment", () => {
    expect(client.length).toBeGreaterThan(0);
    for (const f of client) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/lib\/(api|identity)["']|@\/auth["']|FINANCE_INTERNAL_TOKEN|process\.env|next-auth/);
    }
  });
  test("household client code calls only same-origin /api paths", () => {
    const call = readFileSync(join(root, "lib/call.ts"), "utf8");
    expect(call).toMatch(/fetch\(`\/api\/v1\$\{path\}`/);
    expect(call).not.toMatch(/https?:\/\//);
    for (const f of client.filter((f) => /household|accounts/.test(f))) expect(readFileSync(f, "utf8"), f).not.toMatch(/fetch\(\s*["'`]https?:/);
  });
});

describe("signed-out detection", () => {
  test("a 401 or any redirect is never success", () => {
    expect(isSignedOut({ status: 401 })).toBe(true);
    expect(isSignedOut({ status: 0, type: "opaqueredirect" })).toBe(true);
    expect(isSignedOut({ status: 307 })).toBe(true);
    expect(isSignedOut({ status: 200, redirected: true })).toBe(true);
    expect(isSignedOut({ status: 200 })).toBe(false);
    expect(isSignedOut({ status: 409 })).toBe(false);
  });
  test("the message says the session ended; ambiguous_user has its own", () => {
    expect(errorMessage("add", 401)).toBe("Your session has ended.");
    expect(errorMessage("add", 409, "ambiguous_user")).toContain("More than one person");
  });
});

describe("same-origin check for writes", () => {
  const base = { method: "POST", secFetchSite: null, origin: null, host: "finance.example.com" };
  test("cross-site and same-site POST are refused", () => {
    expect(sameOriginAllowed({ ...base, secFetchSite: "cross-site" })).toBe(false);
    expect(sameOriginAllowed({ ...base, secFetchSite: "same-site" })).toBe(false);
  });
  test("same-origin and direct navigation are allowed", () => {
    expect(sameOriginAllowed({ ...base, secFetchSite: "same-origin" })).toBe(true);
    expect(sameOriginAllowed({ ...base, secFetchSite: "none" })).toBe(true);
  });
  test("without Sec-Fetch-Site, Origin must match the host", () => {
    expect(sameOriginAllowed({ ...base, origin: "https://finance.example.com" })).toBe(true);
    expect(sameOriginAllowed({ ...base, origin: "https://evil.example.net" })).toBe(false);
    expect(sameOriginAllowed({ ...base, origin: "https://finance.example.com.evil.net" })).toBe(false);
    expect(sameOriginAllowed({ ...base, origin: "null" })).toBe(false);
  });
  test("a write with neither header is refused", () => {
    expect(sameOriginAllowed(base)).toBe(false);
    expect(sameOriginAllowed({ ...base, secFetchSite: "cross-site", origin: "https://finance.example.com" })).toBe(false);
    expect(sameOriginAllowed({ ...base, origin: "https://finance.example.com", host: null })).toBe(false);
  });
  test("GET and HEAD are not checked", () => {
    expect(sameOriginAllowed({ ...base, method: "GET", secFetchSite: "cross-site" })).toBe(true);
    expect(sameOriginAllowed({ ...base, method: "HEAD" })).toBe(true);
    for (const m of ["PUT", "PATCH", "DELETE"]) expect(sameOriginAllowed({ ...base, method: m })).toBe(false);
  });
});
