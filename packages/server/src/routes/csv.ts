import { cleanMapping, decodeCsv, jobs, orm, parseCsv, parseCsvRows, schema, type Check, type CsvMapping } from "@finance/core";
import { Hono, type Context } from "hono";
import { checkStorable, loadMappings, MAPPINGS_KEY, MAX_CSV_BYTES } from "../csv-job";

import type { Env } from "../identity";
import { ctxOf, dbOf, txOf, visible } from "../scope";
const { and, eq, inArray, isNull, sql: q } = orm;
const { files, jobs: jobsTable, settings } = schema;

/** The stored array without the entry of this name, as one SQL expression over the current value. */
const without = (name: string) => q`(select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(${settings.value}) e where e->>'name' <> ${name})`;

/** Replace the mapping of the same name, or append. The SQL below does the same atomically; this documents and tests the rule. */
export const withMapping = (list: CsvMapping[], m: CsvMapping): CsvMapping[] => [...list.filter((x) => x.name !== m.name), m];

interface Preview {
  total: number;
  rows: { line: number; cells: string[] }[];
  error?: string;
  result?: { problem?: string; reconciled: boolean; checks: Check[]; opening?: number; closing?: number; count: number; txns: { date: string; amount: number; text: string }[] };
}

// Records shown beyond the preamble and the footer the mapping declares, and how far those are followed.
const HEAD = 30;
const TAIL = 10;
const MAX_DECLARED = 200;
const declared = (n: unknown) => (typeof n === "number" && n > 0 ? Math.min(Math.floor(n), MAX_DECLARED) : 0);

/**
 * Try a mapping against a sample without storing anything: the first and last records (for choosing
 * columns and cells; `layout` widens them past a long preamble or footer), and, when a mapping is
 * given, what the parser makes of the file.
 */
export function testMapping(bytes: Uint8Array, delimiter: string, mapping?: unknown, layout: { skipLines?: unknown; footerLines?: unknown } = {}): Preview {
  const text = decodeCsv(bytes);
  let all: string[][];
  try {
    all = parseCsvRows(text, delimiter);
  } catch (e) {
    return { total: 0, rows: [], error: e instanceof Error ? e.message : String(e) };
  }
  const rows = all
    .map((cells, line) => ({ line, cells }))
    .filter(({ line }) => line < declared(layout.skipLines) + HEAD || line >= all.length - declared(layout.footerLines) - TAIL)
    .map(({ line, cells }) => ({ line, cells: cells.slice(0, 40).map((c) => c.slice(0, 120)) }));
  const out = { total: all.length, rows };
  if (mapping === undefined) return out;
  const problem = checkStorable(mapping);
  if (problem) return { ...out, result: { problem, reconciled: false, checks: [], count: 0, txns: [] } };
  const s = parseCsv(text, mapping as CsvMapping);
  const txns = s.txns.slice(0, 5).map((t) => ({ date: t.date, amount: t.amount, text: t.text.slice(0, 200) }));
  return { ...out, result: { reconciled: s.reconciled, checks: s.checks, opening: s.opening, closing: s.closing, count: s.txns.length, txns } };
}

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

  // The sample travels as base64: it keeps the file's bytes (and so its encoding) through the web app's JSON proxy.
  app.post("/csv-mappings/test", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { sample?: unknown; delimiter?: unknown; mapping?: unknown; skipLines?: unknown; footerLines?: unknown } | null;
    const { sample, delimiter = ",", mapping } = body ?? {};
    if (typeof sample !== "string" || typeof delimiter !== "string" || delimiter.length !== 1 || /["\r\n]/.test(delimiter)) return c.json({ error: "sample (base64) and a one-character delimiter are required" }, 400);
    if (sample.length > Math.ceil(MAX_CSV_BYTES / 3) * 4) return c.json({ error: "CSV larger than 5 MB" }, 413);
    const bytes = Buffer.from(sample, "base64");
    if (bytes.length > MAX_CSV_BYTES) return c.json({ error: "CSV larger than 5 MB" }, 413);
    return c.json(testMapping(bytes, delimiter, mapping, body ?? {}));
  });

  const remove = async (c: Context<Env>, name: string) => {
    await dbOf(c)
      .update(settings)
      .set({ value: without(name) })
      .where(and(visible(settings, ctxOf(c)), isNull(settings.userId), eq(settings.key, MAPPINGS_KEY)));
    return c.json({ ok: true });
  };
  app.delete("/csv-mappings/:name", (c) => remove(c, c.req.param("name")));
  // The name as a query parameter survives the web proxy whatever characters it holds.
  app.delete("/csv-mappings", (c) => remove(c, c.req.query("name") ?? ""));
  return app;
}
