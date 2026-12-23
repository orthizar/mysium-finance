import { cleanMapping, jobs, orm, schema, type CsvMapping } from "@finance/core";
import { Hono } from "hono";
import { checkStorable, loadMappings, MAPPINGS_KEY } from "../csv-job";

import type { Env } from "../identity";
import { ctxOf, dbOf, txOf, visible } from "../scope";
const { and, eq, inArray, isNull, sql: q } = orm;
const { files, jobs: jobsTable, settings } = schema;

/** The stored array without the entry of this name, as one SQL expression over the current value. */
const without = (name: string) => q`(select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(${settings.value}) e where e->>'name' <> ${name})`;

/** Replace the mapping of the same name, or append. The SQL below does the same atomically; this documents and tests the rule. */
export const withMapping = (list: CsvMapping[], m: CsvMapping): CsvMapping[] => [...list.filter((x) => x.name !== m.name), m];

/** The household's CSV mappings (a household setting, shared by its members): list, register (by name) and remove. Stored in the settings table. */
export function csvRoutes() {
  const app = new Hono<Env>();

  app.get("/csv-mappings", async (c) => c.json({ mappings: await loadMappings(txOf(c), c.get("householdId")) }));

  app.put("/csv-mappings", async (c) => {
    const m = await c.req.json().catch(() => null);
    const bad = checkStorable(m);
    if (bad) return c.json({ error: bad }, 400);
    const clean = cleanMapping(m as CsvMapping);
    // One statement: the conflict update runs under the row lock, so concurrent PUTs cannot drop each other's mapping.
    await dbOf(c)
      .insert(settings)
      .values({ householdId: c.get("householdId"), key: MAPPINGS_KEY, value: [clean] })
      .onConflictDoUpdate({ target: [settings.householdId, settings.key], targetWhere: isNull(settings.userId), set: { value: q`${without(clean.name)} || excluded.value` } });
    // CSVs that no mapping could book yet are parsed again; the last reason stays on them until then.
    const waiting = await dbOf(c)
      .select({ id: files.id })
      .from(files)
      .where(
        and(
          visible(files, ctxOf(c)),
          eq(files.kind, "csv"),
          inArray(files.state, ["held", "review"]),
          q`not exists (select 1 from ${jobsTable} where ${jobsTable.kind} = 'parse' and ${jobsTable.status} = 'queued' and ${jobsTable.payload}->>'fileId' = ${files.id}::text)`,
        ),
      );
    for (const f of waiting) await jobs.enqueue(txOf(c), "parse", { fileId: f.id }, "cpu", c.get("householdId"));
    return c.json({ ok: true });
  });

  app.delete("/csv-mappings/:name", async (c) => {
    await dbOf(c)
      .update(settings)
      .set({ value: without(c.req.param("name")) })
      .where(and(visible(settings, ctxOf(c)), isNull(settings.userId), eq(settings.key, MAPPINGS_KEY)));
    return c.json({ ok: true });
  });
  return app;
}
