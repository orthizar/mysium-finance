import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// RFC 0001 stage 3: the context reaches Postgres through parameterised set_config only, and no query
// is assembled from strings. `sql.raw` and `unsafe(` are therefore kept out of the application code;
// the migration runner (it executes the SQL files) and the tests are the only places that may use them.
const ROOTS = [new URL("./", import.meta.url).pathname, new URL("../../core/src/", import.meta.url).pathname];
const ALLOWED = new Set(["core/src/db/index.ts"]); // migrate(): executes the migration files
const FORBIDDEN = /\bunsafe\s*\(|\.raw\s*\(|\bsql\.raw\b/;

function* walk(dir: string): Generator<string> {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (p.endsWith(".ts")) yield p;
  }
}

test("sql.raw and unsafe( are not used in the server or core sources outside the migration runner and tests", () => {
  const hits: string[] = [];
  for (const root of ROOTS)
    for (const file of walk(root)) {
      if (/\.test\.ts$|\/test-support\/|\/int-support\.ts$|\/scripts\//.test(file)) continue;
      const rel = file.slice(file.indexOf("packages/") + "packages/".length);
      if (ALLOWED.has(rel)) continue;
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (FORBIDDEN.test(line.replace(/\/\/.*$/, ""))) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  expect(hits).toEqual([]);
});

test("the lint would catch a violation (its pattern)", () => {
  for (const bad of ["await sql.unsafe(`set app.household_id = '${id}'`)", "tx.unsafe(x)", "sql.raw(x)", "q.raw(x)"]) expect(FORBIDDEN.test(bad)).toBe(true);
  for (const ok of ["await tx`select set_config('app.household_id', ${id}, true)`", "// unsafe() is not used"]) expect(FORBIDDEN.test(ok.replace(/\/\/.*$/, ""))).toBe(false);
});
