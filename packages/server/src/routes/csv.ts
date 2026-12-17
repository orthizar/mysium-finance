import type { CsvMapping, Sql } from "@finance/core";
import { Hono } from "hono";
import { checkStorable, loadMappings, MAPPINGS_KEY } from "../csv-job";

type Env = { Variables: { owner: string } };

/** Replace the mapping of the same name, or append. Pure, so it is tested without a database. */
export const withMapping = (list: CsvMapping[], m: CsvMapping): CsvMapping[] => [...list.filter((x) => x.name !== m.name), m];

/** The owner's CSV mappings: list, register (by name) and remove. Stored in the settings table. */
export function csvRoutes(sql: Sql) {
  const app = new Hono<Env>();
  const save = (owner: string, list: CsvMapping[]) =>
    sql`insert into settings (owner, key, value) values (${owner}, ${MAPPINGS_KEY}, ${sql.json(list as never)})
        on conflict (owner, key) do update set value = excluded.value`;

  app.get("/csv-mappings", async (c) => c.json({ mappings: await loadMappings(sql, c.get("owner")) }));

  app.put("/csv-mappings", async (c) => {
    const m = await c.req.json().catch(() => null);
    const bad = checkStorable(m);
    if (bad) return c.json({ error: bad }, 400);
    const owner = c.get("owner");
    await save(owner, withMapping(await loadMappings(sql, owner), m as CsvMapping));
    return c.json({ ok: true });
  });

  app.delete("/csv-mappings/:name", async (c) => {
    const owner = c.get("owner");
    await save(owner, (await loadMappings(sql, owner)).filter((x) => x.name !== c.req.param("name")));
    return c.json({ ok: true });
  });
  return app;
}
