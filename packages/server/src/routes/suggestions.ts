// Ask for model suggestions and read them (issue #24). Nothing here books or categorises: a person
// does that with the existing category route.
import { jobs, orm, schema } from "@finance/core";
import { Hono, type Context } from "hono";
import type { Env } from "../identity";
import { mayProcess, type ProviderInfo } from "../llm";
import { parseState } from "../receipts";
import { ctxOf, dbOf, txOf, visible, lockJobs } from "../scope";
import { uncategorised, unknownLayout, unsuggested } from "../suggest";

const { and, desc, eq, sql: q, isNotNull } = orm;
const { files, jobs: jobsTable, suggestions, transactions } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Documents queued by one press; the rest with the next. */
const MAX_FILES = 50;

export function suggestionRoutes(provider: ProviderInfo | null = null, categoriesOn = false) {
  const app = new Hono<Env>();
  const on = !!provider && categoriesOn;
  const refuse = (c: Context<Env>, status: 404 | 409, code: string) => c.json({ error: code, code }, status);
  const active = q`${jobsTable.status} in ('queued', 'running')`;
  const jobsOf = (c: Context<Env>, kind: string, fileId: string) => and(visible(jobsTable, ctxOf(c)), eq(jobsTable.kind, kind), q`${jobsTable.payload}->>'fileId' = ${fileId}`);

  // A suggestion has no private_to of its own: the household condition here, its booking and file by
  // their own conditions, and row-level security for both.
  app.get("/suggestions", async (c) => {
    if (!on) return c.json({ enabled: false, pending: 0, destination: null, items: [] });
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const items = await d
      .select({ transactionId: suggestions.transactionId, category: q<string>`${suggestions.data} ->> 'category'`, model: suggestions.model })
      .from(suggestions)
      .innerJoin(transactions, and(eq(transactions.id, suggestions.transactionId), visible(transactions, ctx)))
      .where(and(visible(suggestions, ctx), eq(suggestions.kind, "category"), uncategorised(), q`${suggestions.data} ->> 'category' is not null`));
    // Only what the worker is on or may claim, for a file the caller sees: a job waiting for an opt-in is not under way.
    const [row] = await d
      .select({ n: q<number>`count(*)::int` })
      .from(jobsTable)
      .innerJoin(files, and(q`${files.id}::text = ${jobsTable.payload}->>'fileId'`, visible(files, ctx)))
      .where(
        and(
          visible(jobsTable, ctx),
          eq(jobsTable.kind, "suggest-categories"),
          q`(${jobsTable.status} = 'running' or (${jobsTable.status} = 'queued' and llm_file_allowed(${ctx.householdId}, ${files.id})))`,
        ),
      );
    return c.json({ enabled: true, pending: row?.n ?? 0, destination: provider!.destination, items });
  });

  app.post("/suggestions/categories", async (c) => {
    if (!on) return refuse(c, 409, "not_configured");
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const rows = await d
      .selectDistinct({ fileId: transactions.fileId })
      .from(transactions)
      // Suggestions are made per document: a phone event's booking (no file) has none.
      .where(and(visible(transactions, ctx), isNotNull(transactions.fileId), uncategorised(), unsuggested()));
    await lockJobs(txOf(c), ctx.householdId);
    let queued = 0;
    let refused = 0;
    for (const fileId of rows.map((r) => r.fileId!)) {
      if (queued === MAX_FILES) break;
      // The worker asks again before it claims and before it sends; this only avoids queueing in vain.
      if ((await parseState(d, ctx.householdId, fileId)) !== "done" || !(await mayProcess(txOf(c), ctx.householdId, fileId))) {
        refused++;
        continue;
      }
      const [busy] = await d.select({ id: jobsTable.id }).from(jobsTable).where(and(jobsOf(c, "suggest-categories", fileId), active)).limit(1);
      if (!busy) await jobs.enqueue(txOf(c), "suggest-categories", { fileId }, "llm", ctx.householdId);
      queued++;
    }
    if (!queued && refused) return refuse(c, 409, "not_allowed");
    return c.json({ queued, refused });
  });

  async function ownFile(c: Context<Env>) {
    const id = c.req.param("id")!;
    if (!UUID.test(id)) return undefined;
    const [f] = await dbOf(c).select({ id: files.id }).from(files).where(and(eq(files.id, id), visible(files, ctxOf(c))));
    return f;
  }
  /** Whether this file's content may be asked about now, or why not. */
  async function state(c: Context<Env>, fileId: string) {
    const { householdId } = ctxOf(c);
    if (!provider) return "not_configured";
    if (!(await unknownLayout(dbOf(c), householdId, fileId))) return "not_unknown";
    if ((await parseState(dbOf(c), householdId, fileId)) !== "done") return "not_parsed";
    return (await mayProcess(txOf(c), householdId, fileId)) ? "yes" : "not_allowed";
  }

  app.get("/files/:id/extraction", async (c) => {
    const file = await ownFile(c);
    if (!file) return refuse(c, 404, "not_found");
    const canRead = await state(c, file.id);
    const [s] =
      canRead === "not_unknown" || canRead === "not_configured"
        ? []
        : await dbOf(c)
            .select({ data: suggestions.data, model: suggestions.model })
            .from(suggestions)
            .where(and(visible(suggestions, ctxOf(c)), eq(suggestions.fileId, file.id), eq(suggestions.kind, "extraction")));
    const [job] = await dbOf(c).select({ status: jobsTable.status }).from(jobsTable).where(jobsOf(c, "extract", file.id)).orderBy(desc(jobsTable.id)).limit(1);
    return c.json({ canRead, job: job?.status ?? null, destination: provider?.destination ?? null, suggestion: s ? { ...(s.data as object), model: s.model } : null });
  });

  app.post("/files/:id/extraction", async (c) => {
    const file = await ownFile(c);
    if (!file) return refuse(c, 404, "not_found");
    const why = await state(c, file.id);
    if (why !== "yes") return refuse(c, 409, why);
    await lockJobs(txOf(c), ctxOf(c).householdId);
    const [busy] = await dbOf(c).select({ id: jobsTable.id }).from(jobsTable).where(and(jobsOf(c, "extract", file.id), active)).limit(1);
    if (!busy) await jobs.enqueue(txOf(c), "extract", { fileId: file.id }, "llm", ctxOf(c).householdId);
    return c.json({ queued: true });
  });

  return app;
}
