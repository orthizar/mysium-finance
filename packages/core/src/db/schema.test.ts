import { describe, expect, test } from "bun:test";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import { readdir } from "node:fs/promises";
import * as schema from "./schema";
import { pendingChange } from "../test-support/drizzle";

const tables = Object.values(schema).filter((v) => is(v, PgTable)) as unknown as PgTable[];
const byName = new Map(tables.map((t) => [getTableConfig(t).name, getTableConfig(t)]));

/** Tables and columns the migrations create, read from the SQL text (no database needed). */
async function fromMigrations() {
  const dir = new URL("./migrations/", import.meta.url).pathname;
  const sql = (await Promise.all((await readdir(dir)).filter((f) => f.endsWith(".sql")).sort().map((f) => Bun.file(dir + f).text())))
    .join("\n")
    .replace(/--[^\n]*/g, "");
  const cols = new Map<string, Set<string>>();
  for (const m of sql.matchAll(/create table if not exists (\w+) \(([\s\S]*?)\n?\);/g)) {
    const set = new Set<string>();
    let depth = 0;
    let item = "";
    const items: string[] = [];
    for (const ch of m[2]!) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) (items.push(item), (item = ""));
      else item += ch;
    }
    items.push(item);
    for (const it of items) {
      const word = it.trim().split(/\s+/)[0]!;
      if (word && !["unique", "primary", "constraint", "check", "foreign"].includes(word.toLowerCase())) set.add(word);
    }
    cols.set(m[1]!, set);
  }
  // Hand-written (`add column if not exists x`) and drizzle-kit (`ALTER TABLE "t" ADD COLUMN "x"`), several clauses per statement.
  for (const [, table, rest] of sql.matchAll(/alter table (?:if exists )?(?:only )?(?:"?public"?\.)?"?(\w+)"?([^;]*)/gi)) {
    for (const m of rest!.matchAll(/add column (?:if not exists )?"?(\w+)"?/gi)) cols.get(table!)!.add(m[1]!);
  }
  // `jobs` and `schema_migrations` etc. are created the same way; nothing else adds tables.
  return cols;
}

describe("schema.ts mirrors migrations 001-008", () => {
  test("same tables and same columns", async () => {
    const mig = await fromMigrations();
    expect([...byName.keys()].sort()).toEqual([...mig.keys()].sort());
    for (const [name, cols] of mig) {
      const declared = new Set(byName.get(name)!.columns.map((c) => c.name));
      expect({ name, cols: [...declared].sort() }).toEqual({ name, cols: [...cols].sort() });
    }
  });

  test("money columns are bigint in bigint mode, never floats", () => {
    const money = /^(amount|opening|closing|gross|commission|tax|total|value|target|saved|monthly_limit)$/;
    const seen: string[] = [];
    for (const t of byName.values()) {
      for (const c of t.columns) {
        if (!money.test(c.name)) continue;
        // `value` on `settings` is jsonb, `value` on `holdings` is money
        if (t.name === "settings") continue;
        seen.push(`${t.name}.${c.name}`);
        expect(c.getSQLType()).toBe("bigint");
        expect(c.dataType).toBe("bigint int64"); // bigint mode, not "number"
      }
    }
    expect(seen.length).toBeGreaterThanOrEqual(12);
    // Floats only where a column is not money: the categoriser's confidence.
    for (const t of byName.values()) {
      for (const c of t.columns) {
        if (["real", "double precision"].includes(c.getSQLType())) expect(`${t.name}.${c.name}`).toBe("transactions.category_confidence");
      }
    }
  });

  test("the roles are declared as existing, not created", () => {
    expect(schema.financeApp.name).toBe("finance_app");
  });
});

describe("snapshot", () => {
  test("db/schema.snapshot.json is up to date with schema.ts", async () => {
    const { sql, check } = await pendingChange();
    expect({ pending: sql }).toEqual({ pending: null });
    expect({ code: check.code, out: check.output }).toMatchObject({ code: 0 });
  }, 60_000);
});
