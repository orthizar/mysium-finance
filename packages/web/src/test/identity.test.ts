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
  test("CR/LF in a name is encoded, never forwarded raw", () => {
    const h = identityHeaders({ ...id, name: "a\r\nx: y" })!;
    expect(h["x-finance-name"]).toBe("a%0D%0Ax%3A%20y");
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
