import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PARSER_VERSION } from "./index";
import { parserSources, parserVersion } from "./version";

test("the version is a short hash that stays the same between calls", () => {
  expect(PARSER_VERSION).toMatch(/^[0-9a-f]{12}$/);
  expect(parserVersion()).toBe(PARSER_VERSION);
});

test("every relative import of a hashed file is itself hashed", () => {
  const files = new Set(parserSources());
  for (const f of files) {
    for (const m of readFileSync(f, "utf8").matchAll(/(?:from|import)\s+["'](\.[^"']*)["']/g)) {
      const target = resolve(dirname(f), m[1]!);
      expect(files.has(`${target}.ts`) || files.has(`${target}/index.ts`)).toBe(true);
    }
  }
});

test("tests are not part of the version", () => {
  expect(parserSources().some((f) => /\.test\.ts$/.test(f))).toBe(false);
});
