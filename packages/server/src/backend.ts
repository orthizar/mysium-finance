import { connect, migrate } from "@finance/core";
import { Hono } from "hono";
import { seedCategories } from "./categorise-job";
import { csvRoutes } from "./routes/csv";
import { fileRoutes, MAX_UPLOAD } from "./routes/files";
import { money } from "./routes/money";
import { ingestRoute, sqlDeps, tokenRoutes } from "./routes/tokens";

/**
 * The API. The web tier calls /v1 over the stack's internal network, with a
 * shared token and the signed-in username. The reverse proxy routes exactly one path
 * here directly: POST /api/ingest, authenticated by a per-device ingest token.
 */
const sql = connect();
await migrate(sql);
await seedCategories(sql);
const INTERNAL = (await Bun.file(process.env.FINANCE_INTERNAL_TOKEN_FILE ?? "/run/secrets/internal_token").text()).trim();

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

app.route("/v1", fileRoutes(sql));
app.route("/v1", money(sql));
app.route("/v1", csvRoutes(sql));

app.get("/v1/status", async (c) => {
  const counts = await sql`select requires, status, count(*)::int as n from jobs group by 1, 2`;
  return c.json({ jobs: counts });
});

export default { port: Number(process.env.PORT ?? 8080), fetch: app.fetch, maxRequestBodySize: MAX_UPLOAD };
