import { connect, jobs, migrate, PARSER_VERSION } from "@finance/core";
import { Hono } from "hono";
import { seedCategories } from "./categorise-job";
import { ingest } from "./ingest";
import { csvRoutes } from "./routes/csv";
import { money } from "./routes/money";
import { ingestRoute, sqlDeps, tokenRoutes } from "./routes/tokens";
import { pathOf } from "./store";

/**
 * The API. The web tier calls /v1 over the stack's internal network, with a
 * shared token and the signed-in username. The reverse proxy routes exactly one path
 * here directly: POST /api/ingest, authenticated by a per-device ingest token.
 */
const sql = connect();
await migrate(sql);
await seedCategories(sql);
const INTERNAL = (await Bun.file(process.env.FINANCE_INTERNAL_TOKEN_FILE ?? "/run/secrets/internal_token").text()).trim();
const MAX_UPLOAD = 200 * 1024 * 1024;

type Env = { Variables: { owner: string } };
const app = new Hono<Env>();

app.get("/health", async (c) => {
  await sql`select 1`;
  return c.json({ ok: true });
});

app.use("/v1/*", async (c, next) => {
  const auth = c.req.header("authorization") ?? "";
  const owner = c.req.header("x-finance-user") ?? "";
  if (auth !== `Bearer ${INTERNAL}` || !owner) return c.json({ error: "unauthorized" }, 401);
  c.set("owner", owner);
  await next();
});

app.route("/", ingestRoute(sqlDeps(sql)));
app.route("/v1", tokenRoutes(sql));

app.post("/v1/files", async (c) => {
  const body = await c.req.parseBody({ all: true });
  const files = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File);
  if (!files.length) return c.json({ error: "no file" }, 400);
  if (files.reduce((a, f) => a + f.size, 0) > MAX_UPLOAD) return c.json({ error: "too large" }, 413);
  const results = [];
  for (const f of files) results.push(...(await ingest(sql, c.get("owner"), f.name, new Uint8Array(await f.arrayBuffer()))));
  return c.json({ results });
});

app.get("/v1/files", async (c) => {
  const rows = await sql`
    select f.id, f.name, f.kind, f.size, f.uploaded_at, p.status, p.summary, p.checks, p.error,
      (select status from jobs j where j.kind = 'parse' and j.payload->>'fileId' = f.id::text order by j.id desc limit 1) as job
    from files f left join parses p on p.file_id = f.id and p.current
    where f.owner = ${c.get("owner")}
    order by coalesce((p.summary->>'periodEnd')::date, f.uploaded_at::date) desc, f.name`;
  return c.json({ files: rows });
});

app.get("/v1/files/:id", async (c) => {
  const [file] = await sql`select id, name, kind, mime, size, uploaded_at from files where id = ${c.req.param("id")} and owner = ${c.get("owner")}`;
  if (!file) return c.json({ error: "not found" }, 404);
  const [p] = await sql`select status, parser, parser_version, checks, pages, summary, error, created_at from parses where file_id = ${file.id} and current`;
  const txns = await sql`select id, booking_date, value_date, amount, text, details, counterparty, category_hint, fx, boxes
                         from transactions where file_id = ${file.id} order by booking_date, id`;
  return c.json({ file, parse: p ?? null, transactions: txns, parserVersion: PARSER_VERSION });
});

app.get("/v1/files/:id/raw", async (c) => {
  const [file] = await sql`select sha256, mime, name from files where id = ${c.req.param("id")} and owner = ${c.get("owner")}`;
  if (!file) return c.json({ error: "not found" }, 404);
  return new Response(Bun.file(pathOf(file.sha256)), {
    headers: { "content-type": file.mime, "cache-control": "private, max-age=31536000, immutable" },
  });
});

app.post("/v1/files/:id/reparse", async (c) => {
  const [file] = await sql`select id from files where id = ${c.req.param("id")} and owner = ${c.get("owner")}`;
  if (!file) return c.json({ error: "not found" }, 404);
  await jobs.enqueue(sql, "parse", { fileId: file.id });
  return c.json({ queued: true });
});

app.get("/v1/transactions", async (c) => {
  const q = c.req.query("q")?.trim();
  const limit = Math.min(Number(c.req.query("limit") ?? 100), 500);
  const offset = Number(c.req.query("offset") ?? 0);
  const like = q ? `%${q}%` : null;
  const rows = await sql`
    select t.id, t.booking_date, t.amount, t.text, t.counterparty, t.category_hint, t.category_id, t.fx, t.file_id, a.kind as account_kind, a.number as account
    from transactions t join accounts a on a.id = t.account_id
    where t.owner = ${c.get("owner")}
      and (${like}::text is null or t.text ilike ${like} or t.counterparty ilike ${like} or t.category_hint ilike ${like})
    order by t.booking_date desc, t.id limit ${limit} offset ${offset}`;
  return c.json({ transactions: rows });
});

/**
 * Monthly in/out by category kind: transfers between own accounts and saving/investing are
 * neither income nor spending, and a linked payback nets its expense instead of being income.
 */
app.get("/v1/summary/monthly", async (c) => {
  const owner = c.get("owner");
  const rows = await sql`
    select to_char(date_trunc('month', t.booking_date), 'YYYY-MM') as month,
      sum(t.amount) filter (where t.amount > 0 and k.kind = 'income') as income,
      -sum(t.amount) filter (where k.kind = 'expense') as spending,
      -sum(t.amount) filter (where k.kind = 'savings') as saved
    from transactions t left join categories k on k.id = coalesce(t.category_id, 'other.uncategorised')
    where t.owner = ${owner} and t.id not in (select income_id from reimbursements where owner = ${owner})
    group by 1 order by 1`;
  // Reimbursement income is subtracted from the month of the expense it pays back.
  const back = await sql`
    select to_char(date_trunc('month', e.booking_date), 'YYYY-MM') as month, sum(i.amount) as amount
    from reimbursements r join transactions e on e.id = r.expense_id join transactions i on i.id = r.income_id
    where r.owner = ${owner} group by 1`;
  const m = new Map(back.map((b) => [b.month as string, Number(b.amount)]));
  return c.json({ months: rows.map((r) => ({ ...r, spending: String(Number(r.spending ?? 0) - (m.get(r.month) ?? 0)) })) });
});

app.route("/v1", money(sql));
app.route("/v1", csvRoutes(sql));

app.get("/v1/status", async (c) => {
  const counts = await sql`select requires, status, count(*)::int as n from jobs group by 1, 2`;
  return c.json({ jobs: counts });
});

export default { port: Number(process.env.PORT ?? 8080), fetch: app.fetch, maxRequestBodySize: MAX_UPLOAD };
