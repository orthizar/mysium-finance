import { Gate, jobs, ollama, withCtx, type JsonSchema, type Sql } from "@finance/core";
import { afterAll, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { appOf, asOwner, integration, ownerMiddleware } from "./int-support";
import { consented, NotOptedIn, optedIn, providerInfo, runLlmJob, type LlmHandler } from "./llm";
import { householdRoutes } from "./routes/household";

// RFC 0006: no document reaches a provider unless the operator configured one AND the household
// opted in (migration 020). The provider is an in-process fake; synthetic data only.

let up = true;
let chat = 200;
const sent: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/api/show") return new Response("{}", { status: up ? 200 : 503 });
    sent.push(await req.text());
    return Response.json({ model: "m", done: true, done_reason: "stop", message: { content: '{"ok":true}' } }, { status: chat });
  },
});
afterAll(() => server.stop(true));

const env = { FINANCE_LLM_PROVIDER: "ollama", FINANCE_LLM_BASE_URL: `http://127.0.0.1:${server.port}`, FINANCE_LLM_MODEL: "m" };
const inference = ollama({ baseUrl: env.FINANCE_LLM_BASE_URL, model: "m" });
const gate = () => new Gate((s) => inference.available(s), 0);
const SCHEMA: JsonSchema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
const handlers: Record<string, LlmHandler> = {
  probe: async (_run, job, inf) => {
    await inf.complete({ system: "s", prompt: String(job.payload.text), schema: SCHEMA, maxTokens: 10, signal: new AbortController().signal });
  },
};

const app = (sql: Sql, configured: boolean) => {
  const hono = new Hono<Env>();
  hono.use("*", ownerMiddleware(sql));
  hono.route("/v1", householdRoutes(configured ? providerInfo(env) : null));
  return async (who: string, method: string, path: string, body?: unknown) => {
    const res = await hono.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
};

const job = async (sql: Sql, id: number) => (await sql`select status, attempts, error from jobs where id = ${id}`)[0]!;
const add = async (sql: Sql, householdId: string | null, text: string) => {
  await jobs.enqueue(appOf(sql), "probe", { text }, "llm", householdId);
  return (await sql`select max(id)::int as id from jobs`)[0]!.id as number;
};
const due = (sql: Sql) => sql`update jobs set run_after = now() where status = 'queued'`;

integration("model inference: the household opt-in and the llm queue (migration 020)", (db) => {
  test("off by default; only an admin switches it, and only on when a provider is configured", async () => {
    const { sql, app: pool } = db();
    const on = app(sql, true);
    const off = app(sql, false);
    const admin = await asOwner(sql, "anna");
    await asOwner(sql, "bea");
    expect((await on("anna", "POST", "/household/members", { username: "bea" })).status).toBe(201);

    expect((await on("anna", "GET", "/household")).json.inference).toEqual({ enabled: false, provider: { name: "ollama", destination: `127.0.0.1:${server.port}`, model: "m", visionModel: null } });
    expect((await off("anna", "GET", "/household")).json.inference).toEqual({ enabled: false, provider: null });

    expect(await off("anna", "PUT", "/household/inference", { enabled: true })).toMatchObject({ status: 409, json: { code: "not_configured" } });
    expect(await on("bea", "PUT", "/household/inference", { enabled: true })).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect(await on("anna", "PUT", "/household/inference", { enabled: "yes" })).toMatchObject({ status: 400 });
    expect(await optedIn(pool, admin.householdId)).toBe(false);

    expect((await on("anna", "PUT", "/household/inference", { enabled: true })).status).toBe(200);
    expect(await optedIn(pool, admin.householdId)).toBe(true);
    expect((await on("bea", "GET", "/household")).json.inference.enabled).toBe(true);
    // Another household is not affected, and finance_app cannot write the column itself.
    expect(await optedIn(pool, (await asOwner(sql, "carl")).householdId)).toBe(false);
    await expect((async () => withCtx(pool, { householdId: admin.householdId, userId: admin.userId }, (tx) => tx`update households set llm_enabled = true`))()).rejects.toThrow("permission denied");
    // Turning it off works without a provider.
    expect((await off("anna", "PUT", "/household/inference", { enabled: false })).status).toBe(200);
    expect(await optedIn(pool, admin.householdId)).toBe(false);
  });

  test("a job of a household that did not opt in is never claimed and nothing is sent", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const no = await asOwner(sql, "dora");
    const yes = await asOwner(sql, "emil");
    await call("emil", "PUT", "/household/inference", { enabled: true });
    const blocked = await add(sql, no.householdId, "MUSTER DORA");
    const nobody = await add(sql, null, "MUSTER NIEMAND");
    const allowed = await add(sql, yes.householdId, "MUSTER EMIL");

    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(true);
    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(false);
    expect(await job(sql, allowed)).toMatchObject({ status: "done" });
    for (const id of [blocked, nobody]) expect(await job(sql, id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(sent.length).toBe(1);
    expect(sent[0]).toContain("MUSTER EMIL");
    // The cpu loop does not take llm jobs.
    expect(await jobs.claim(pool, "cpu")).toBeUndefined();
    await sql`delete from jobs`;
  });

  test("opting out after the claim stops the call; a provider that is down costs no attempt, a bad answer does", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const h = (await asOwner(sql, "fritz")).householdId;
    await call("fritz", "PUT", "/household/inference", { enabled: true });
    sent.length = 0;

    const revoked = await add(sql, h, "MUSTER FRITZ");
    const revoking: Record<string, LlmHandler> = {
      probe: async (run, j, inf) => {
        await call("fritz", "PUT", "/household/inference", { enabled: false });
        await handlers.probe!(run, j, inf);
      },
    };
    expect(await runLlmJob(pool, inference, gate(), revoking)).toBe(true);
    expect(sent.length).toBe(0);
    expect(await job(sql, revoked)).toMatchObject({ status: "queued", attempts: 0, error: new NotOptedIn().message });
    await call("fritz", "PUT", "/household/inference", { enabled: true });
    await due(sql);

    up = false; // the gate is closed: not even claimed
    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(false);
    up = true;
    chat = 503; // available, then failing: free, and the gate trips
    const closing = new Gate((s) => inference.available(s));
    expect(await runLlmJob(pool, inference, closing, handlers)).toBe(true);
    expect(await job(sql, revoked)).toMatchObject({ status: "queued", attempts: 0 });
    await due(sql);
    expect(await runLlmJob(pool, inference, closing, handlers)).toBe(false);
    chat = 400; // the provider rejects the request: an attempt is spent
    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(true);
    expect(await job(sql, revoked)).toMatchObject({ status: "queued", attempts: 1 });
    chat = 200;
    await due(sql);
    // A worker without a handler for the kind leaves it alone.
    expect(await runLlmJob(pool, inference, gate(), {})).toBe(false);
    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(true);
    expect(await job(sql, revoked)).toMatchObject({ status: "done" });
  });
});

test("consented: vision asks too, and stays absent without a vision model", async () => {
  const seeing = ollama({ baseUrl: env.FINANCE_LLM_BASE_URL, model: "m", visionModel: "v" });
  const req = { system: "s", prompt: "p", schema: SCHEMA, maxTokens: 10, signal: new AbortController().signal };
  sent.length = 0;
  await expect(consented(seeing, async () => false).vision!(req, [])).rejects.toBeInstanceOf(NotOptedIn);
  await expect(consented(seeing, async () => false).complete(req)).rejects.toBeInstanceOf(NotOptedIn);
  expect(sent.length).toBe(0);
  expect(consented(inference, async () => true).vision).toBeUndefined();
});
