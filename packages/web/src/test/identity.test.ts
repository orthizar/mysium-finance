import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { identityHeaders, isAllowed } from "../lib/identity";

describe("isAllowed", () => {
  test("matches username or sub: entry, trimming spaces", () => {
    expect(isAllowed("anna, bob", "bob", "s1")).toBe(true);
    expect(isAllowed("anna, sub:s1 ", "zed", "s1")).toBe(true);
    expect(isAllowed("anna", "zed", "s1")).toBe(false);
    expect(isAllowed("sub:s2", "zed", "s1")).toBe(false);
  });
  test("empty or unset list admits nobody", () => {
    expect(isAllowed("", "anna", "s1")).toBe(false);
    expect(isAllowed(undefined, "anna", "s1")).toBe(false);
    expect(isAllowed(" , ,", "anna", "s1")).toBe(false);
  });
  test("refuses a missing sub or empty username even if listed", () => {
    expect(isAllowed("anna", "anna", "")).toBe(false);
    expect(isAllowed("anna", "", "s1")).toBe(false);
    expect(isAllowed("", "", "")).toBe(false);
    expect(isAllowed("sub:", "anna", "")).toBe(false);
  });
});

describe("identityHeaders", () => {
  const id = { iss: "https://auth.example.com/", sub: "abc123", username: "anna", name: "Anna Muster" };
  test("sends the contract headers plus legacy x-finance-user", () => {
    expect(identityHeaders(id)).toEqual({
      "x-finance-iss": "https://auth.example.com/",
      "x-finance-sub": "abc123",
      "x-finance-username": "anna",
      "x-finance-user": "anna",
      "x-finance-name": "Anna%20Muster",
    });
  });
  test("name is optional and dropped when odd", () => {
    expect(identityHeaders({ ...id, name: undefined })).not.toHaveProperty("x-finance-name");
    expect(identityHeaders({ ...id, name: "x".repeat(300) })).not.toHaveProperty("x-finance-name");
  });
  test("non-ASCII username and name are percent-encoded", () => {
    const h = identityHeaders({ ...id, username: "müller", name: "Zoë" })!;
    expect(h["x-finance-username"]).toBe("m%C3%BCller");
    expect(h["x-finance-user"]).toBe("m%C3%BCller");
    expect(h["x-finance-name"]).toBe("Zo%C3%AB");
    expect(decodeURIComponent(h["x-finance-name"]!)).toBe("Zoë");
  });
  test("CR/LF in a name drops the name, never forwarded raw", () => {
    const h = identityHeaders({ ...id, name: "a\r\nx: y" })!;
    expect(h["x-finance-name"]).toBeUndefined();
    expect(Object.values(h).join("")).not.toMatch(/[\r\n]/);
  });
  test("rejects missing or odd iss/sub/username", () => {
    expect(identityHeaders(null)).toBeNull();
    expect(identityHeaders({ ...id, iss: "" })).toBeNull();
    expect(identityHeaders({ ...id, sub: undefined })).toBeNull();
    expect(identityHeaders({ ...id, username: "  " })).toBeNull();
    expect(identityHeaders({ ...id, sub: "a\nb" })).toBeNull();
    expect(identityHeaders({ ...id, username: "ü".repeat(100) })).toBeNull(); // encodes to 600
    expect(identityHeaders({ ...id, username: "a".repeat(256) })).toBeNull();
    expect(identityHeaders({ ...id, sub: "x".repeat(256) })).toBeNull();
  });
});

describe("browser boundary", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : [];
    });
  test("no client component imports the modules that hold the token or build identity headers", () => {
    const root = join(import.meta.dir, "..");
    for (const f of files(root)) {
      const src = readFileSync(f, "utf8");
      if (!/^\s*["']use client["']/m.test(src)) continue;
      expect(src, f).not.toMatch(/lib\/(api|identity)["']|@\/auth["']|FINANCE_INTERNAL_TOKEN/);
    }
  });
});

describe("allow-list: sub entries and usernames never mix", () => {
  test("a username equal to a sub: entry does not match it", () => {
    expect(isAllowed("sub:victim", "sub:victim", "attacker")).toBe(false);
    expect(isAllowed("anna, sub:victim", "sub:victim", "attacker")).toBe(false);
    expect(isAllowed("sub:victim", "anna", "victim")).toBe(true);
  });
  test("plain entries match only the username, not the subject", () => {
    expect(isAllowed("s1", "anna", "s1")).toBe(false);
  });
  test("usernames compare after trim and NFC on both sides", () => {
    expect(isAllowed("mu\u0308ller", "m\u00fcller", "s1")).toBe(true);
    expect(isAllowed("m\u00fcller", "mu\u0308ller", "s1")).toBe(true);
    expect(isAllowed("Anna", "anna", "s1")).toBe(false); // no case folding
  });
});

describe("invisible and bidirectional characters", () => {
  test("a username with a zero-width, bidi or control character gets no headers; a display name with one is left out", () => {
    for (const c of ["\u200B", "\u200D", "\u200E", "\u202E", "\u2060", "\u2066", "\uFEFF", "\u0001", "\u0085"]) {
      expect(identityHeaders({ iss: "https://i/", sub: "s", username: "an" + c + "na" })).toBeNull();
      const h = identityHeaders({ iss: "https://i/", sub: "s", username: "anna", name: "A" + c + "B" });
      expect(h).not.toBeNull();
      expect(h!["x-finance-name"]).toBeUndefined();
    }
  });
});
