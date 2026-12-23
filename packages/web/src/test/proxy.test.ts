import { describe, expect, test } from "bun:test";
import { config } from "../proxy";

// The matcher is one regular expression group after the slash. (Next's own test helper is not used:
// importing it changes runtime globals for the test files that run after this one.)
const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);

describe("proxy matcher", () => {
  // Next buffers the body of every matched request and cuts it off at 10 MB.
  test("leaves the upload route alone, which checks the session itself", () => {
    expect(matches("/api/files")).toBe(false);
  });
  test("still covers everything else", () => {
    for (const path of ["/", "/documents", "/api/files/1/raw", "/api/files/1/reparse", "/api/filesystem", "/api/tokens", "/api/v1/files"]) expect(matches(path)).toBe(true);
  });
});
