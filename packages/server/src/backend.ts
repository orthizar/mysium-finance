import { categorySuggestionsOn, cryptoSetting } from "@finance/core";
import { Hono } from "hono";
import { openDatabase } from "./database";
import { authMiddleware, requiredIssuer, type Env } from "./identity";
import { providerInfo } from "./llm";
import { accountRoutes } from "./routes/accounts";
import { bookingRoutes } from "./routes/bookings";
import { csvRoutes } from "./routes/csv";
import { eventDeps, eventRoute, sourceRoutes } from "./routes/events";
import { fileRoutes, MAX_UPLOAD } from "./routes/files";
import { fxRoutes } from "./routes/fx";
import { householdRoutes } from "./routes/household";
import { jobRoutes } from "./routes/jobs";
import { money } from "./routes/money";
import { priceRoutes } from "./routes/prices";
import { receiptRoutes } from "./routes/receipts";
import { suggestionRoutes } from "./routes/suggestions";
import { ingestRoute, sqlDeps, tokenRoutes } from "./routes/tokens";
import { blobs } from "./store";

/**
 * The API. The web tier calls /v1 over the stack's internal network, with a
 * shared token and the signed-in username. The reverse proxy routes exactly two paths
 * here directly: POST /api/ingest and POST /api/events, each authenticated by a per-device token of
 * its own scope.
 */
const ISSUER = requiredIssuer(process.env.OIDC_ISSUER); // before anything touches the database
await blobs().check(); // a misconfigured or unusable store stops the start, not the first upload
cryptoSetting(); // so does a misspelled price source
const llm = providerInfo(); // so does a half-set inference configuration
const sql = await openDatabase();
const INTERNAL = (await Bun.file(process.env.FINANCE_INTERNAL_TOKEN_FILE ?? "/run/secrets/internal_token").text()).trim();

const app = new Hono<Env>();

app.get("/health", async (c) => {
  await sql`select 1`;
  return c.json({ ok: true });
});

app.use("/v1/*", authMiddleware(sql, INTERNAL, ISSUER));

app.route("/", ingestRoute(sqlDeps(sql)));
app.route("/", eventRoute(eventDeps(sql), INTERNAL));
// Handlers get the request's transaction (household context set), never the pool.
app.route("/v1", tokenRoutes());
app.route("/v1", fileRoutes());
app.route("/v1", money());
app.route("/v1", bookingRoutes());
app.route("/v1", sourceRoutes());
app.route("/v1", receiptRoutes(llm));
app.route("/v1", suggestionRoutes(llm, categorySuggestionsOn()));
app.route("/v1", csvRoutes());
app.route("/v1", householdRoutes(llm));
app.route("/v1", jobRoutes(llm));
app.route("/v1", accountRoutes());
app.route("/v1", priceRoutes());
app.route("/v1", fxRoutes());

export default { port: Number(process.env.PORT ?? 8080), fetch: app.fetch, maxRequestBodySize: MAX_UPLOAD };
