import { cleanMapping, db, orm, schema, type CsvMapping, type Sql } from "@finance/core";
import { Hono } from "hono";
import { checkStorable, loadMappings, MAPPINGS_KEY } from "../csv-job";

import type { Env } from "../identity";
const { and, eq, sql: q } = orm;
const { settings } = schema;

/** The stored array without the entry of this name, as one SQL expression over the current value. */
const without = (name: string) => q`(select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(${settings.value}) e where e->>'name' <> ${name})`;

/** Replace the mapping of the same name, or append. The SQL below does the same atomically; this documents and tests the rule. */
export const withMapping = (list: CsvMapping[], m: CsvMapping): CsvMapping[] => [...list.filter((x) => x.name !== m.name), m];

/** The owner's CSV mappings: list, register (by name) and remove. Stored in the settings table. */
export function csvRoutes(sql: Sql) {
  const app = new Hono<Env>();

  app.get("/csv-mappings", async (c) => c.json({ mappings: await loadMappings(sql, c.get("owner")) }));

  app.put("/csv-mappings", async (c) => {
    const m = await c.req.json().catch(() => null);
    const bad = checkStorable(m);
    if (bad) return c.json({ error: bad }, 400);
    const clean = cleanMapping(m as CsvMapping);
    // One statement: the conflict update runs under the row lock, so concurrent PUTs cannot drop each other's mapping.
    await db(sql)
      .insert(settings)
      .values({ owner: c.get("owner"), householdId: c.get("householdId"), key: MAPPINGS_KEY, value: [clean] })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value: q`${without(clean.name)} || excluded.value` } });
    return c.json({ ok: true });
  });

  app.delete("/csv-mappings/:name", async (c) => {
    await db(sql)
      .update(settings)
      .set({ value: without(c.req.param("name")) })
      .where(and(eq(settings.owner, c.get("owner")), eq(settings.key, MAPPINGS_KEY)));
    return c.json({ ok: true });
  });
  return app;
}
