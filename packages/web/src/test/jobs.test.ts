import { expect, test } from "bun:test";
import { inText, kindText, problemText, waitText } from "../lib/jobs";

test("codes become words, and an unknown one never shows itself", () => {
  expect(kindText("parse")).toBe("Read a document");
  expect(kindText("x")).toBe("Background task");
  expect(problemText("unknown")).not.toContain("unknown");
  expect(waitText("no_consent")).toContain("not agreed");
});

test("the next try is relative to the server's clock", () => {
  const now = "2026-01-01T00:00:00Z";
  expect(inText("2026-01-01T00:00:30Z", now)).toBe("in 30 s");
  expect(inText("2026-01-01T00:05:00Z", now)).toBe("in 5 min");
  expect(inText("2026-01-01T03:00:00Z", now)).toBe("in 3 h");
});
