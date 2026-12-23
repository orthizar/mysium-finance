import { Gate, jobs, ollama, withCtx, type Extracted, type JsonSchema, type ParsedDoc, type Sql } from "@finance/core";
import { afterAll, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, appOf, asOwner, integration, ownerMiddleware, parseFile } from "./int-support";
import { consented, mayProcess, NotOptedIn, providerInfo, runLlmJob, type LlmHandler } from "./llm";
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
    const text = await res.text(); // a removal answers 204, no body
    return { status: res.status, json: (text ? JSON.parse(text) : null) as any };
  };
};

const job = async (sql: Sql, id: number) => (await sql`select status, attempts, error from jobs where id = ${id}`)[0]!;
let files = 0;
/** A file uploaded by `owner` into their household, not parsed yet (a scan, an unknown layout). */
const upload = async (sql: Sql, owner: string) => {
  const id = await addFile(sql, owner, "beleg.pdf", "statement", "application/pdf", `synthetic ${files++}`);
  await sql`update files set uploaded_by = ${(await asOwner(sql, owner)).userId} where id = ${id}`;
  return id;
};
/** A clean parse: it reconciled, and its bookings say which (shared) account it concerns. */
const file = async (sql: Sql, owner: string) => {
  const id = await upload(sql, owner);
  const h = (await asOwner(sql, owner)).householdId;
  const [a] = await sql`insert into accounts (household_id, kind, number) values (${h}, 'account', ${"CH00SHARED" + files}) returning id`;
  await sql`insert into statements (household_id, account_id, file_id, opening, closing, reconciled) values (${h}, ${a!.id}, ${id}, 0, 0, true)`;
  await parsed(sql, h, id, "ok", { account: "CH00SHARED" + files });
  return id;
};
const parsed = (sql: Sql, h: string, fileId: string, status: string, summary: Record<string, unknown>) =>
  sql`insert into parses (household_id, file_id, parser, parser_version, status, summary, consent_keys) values (${h}, ${fileId}, 'p', 'v', ${status}, ${sql.json(summary as never)}, true)`;

const pdf: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
/** An evidence document (tax closing, card interest) that names an account and books nothing. */
const closing = (doc: string, account: string) =>
  ({ kind: "evidence", doc, date: "2025-12-31", account, fields: {}, trades: [], holdings: [], boxes: [], checks: [{ name: "balances found", ok: true, expected: 1, actual: 1 }], reconciled: true, txns: [] }) as unknown as ParsedDoc;
const parseAs = (sql: Sql, id: string, doc: ParsedDoc, ocr = false) => parseFile(sql, id, async () => ({ pdf, ocr }), () => doc);
const add = async (sql: Sql, householdId: string | null, text: string, fileId?: string) => {
  await jobs.enqueue(appOf(sql), "probe", { text, fileId }, "llm", householdId);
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

    expect((await on("anna", "GET", "/household")).json.inference).toEqual({ enabled: false, mine: false, provider: { name: "ollama", destination: `127.0.0.1:${server.port}`, model: "m", visionModel: null } });
    expect((await off("anna", "GET", "/household")).json.inference).toEqual({ enabled: false, mine: false, provider: null });

    expect(await off("anna", "PUT", "/household/inference", { enabled: true })).toMatchObject({ status: 409, json: { code: "not_configured" } });
    expect(await on("bea", "PUT", "/household/inference", { enabled: true })).toMatchObject({ status: 403, json: { code: "not_admin" } });
    expect(await on("anna", "PUT", "/household/inference", { enabled: "yes" })).toMatchObject({ status: 400 });
    const f = await file(sql, "anna");
    expect(await mayProcess(pool, admin.householdId, f)).toBe(false);

    expect((await on("anna", "PUT", "/household/inference", { enabled: true })).status).toBe(200);
    expect(await mayProcess(pool, admin.householdId, f)).toBe(true);
    expect((await on("bea", "GET", "/household")).json.inference.enabled).toBe(true);
    // Another household is not affected, and finance_app cannot write the column itself.
    const carl = (await asOwner(sql, "carl")).householdId;
    expect(await mayProcess(pool, carl, await file(sql, "carl"))).toBe(false);
    expect(await mayProcess(pool, carl, f)).toBe(false); // not a file of that household
    await expect((async () => withCtx(pool, { householdId: admin.householdId, userId: admin.userId }, (tx) => tx`update households set llm_enabled = true`))()).rejects.toThrow("permission denied");
    // Turning it off works without a provider.
    expect((await off("anna", "PUT", "/household/inference", { enabled: false })).status).toBe(200);
    expect(await mayProcess(pool, admin.householdId, f)).toBe(false);
  });

  test("a job of a household that did not opt in is never claimed and nothing is sent", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const no = await asOwner(sql, "dora");
    const yes = await asOwner(sql, "emil");
    await call("emil", "PUT", "/household/inference", { enabled: true });
    const blocked = await add(sql, no.householdId, "MUSTER DORA", await file(sql, "dora"));
    const nobody = await add(sql, null, "MUSTER NIEMAND");
    const nofile = await add(sql, yes.householdId, "MUSTER OHNE");
    const allowed = await add(sql, yes.householdId, "MUSTER EMIL", await file(sql, "emil"));

    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(true);
    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(false);
    expect(await job(sql, allowed)).toMatchObject({ status: "done" });
    for (const id of [blocked, nobody, nofile]) expect(await job(sql, id)).toMatchObject({ status: "queued", attempts: 0 });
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

    const revoked = await add(sql, h, "MUSTER FRITZ", await file(sql, "fritz"));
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
    // Busy (rate limit, overload): free although the check still answers, and the gate closes.
    for (const status of [429, 503, 529]) {
      chat = status;
      const busy = new Gate((s) => inference.available(s));
      expect(await runLlmJob(pool, inference, busy, handlers)).toBe(true);
      expect(await job(sql, revoked)).toMatchObject({ status: "queued", attempts: 0 });
      await due(sql);
      expect(await runLlmJob(pool, inference, busy, handlers)).toBe(false);
    }
    // Gone during the call: the job costs nothing and the gate closes.
    chat = 500;
    const closing = new Gate((s) => inference.available(s));
    const dying: Record<string, LlmHandler> = {
      probe: async (run, j, inf) => {
        up = false;
        await handlers.probe!(run, j, inf);
      },
    };
    expect(await runLlmJob(pool, inference, closing, dying)).toBe(true);
    expect(await job(sql, revoked)).toMatchObject({ status: "queued", attempts: 0 });
    up = true;
    await due(sql);
    expect(await runLlmJob(pool, inference, closing, handlers)).toBe(false); // until the next check is due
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

integration("model inference: a private document needs its owner's opt-in too", (db) => {
  test("private files and files feeding a private account wait for the owner; each member switches only themself", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const admin = await asOwner(sql, "gina");
    await asOwner(sql, "hans");
    await call("gina", "POST", "/household/members", { username: "hans" });
    const hans = await asOwner(sql, "hans");
    const h = admin.householdId;
    await call("gina", "PUT", "/household/inference", { enabled: true });

    const own = await file(sql, "gina");
    await sql`update files set private_to = ${hans.userId} where id = ${own}`;
    // A shared file that feeds hans's private account.
    const mixed = await file(sql, "gina");
    const [account] = await sql`insert into accounts (household_id, kind, number, private_to) values (${h}, 'account', 'CH00MUSTER', ${hans.userId}) returning id`;
    await sql`insert into statements (household_id, account_id, file_id, opening, closing, reconciled) values (${h}, ${account!.id}, ${mixed}, 0, 0, true)`;

    sent.length = 0;
    const a = await add(sql, h, "MUSTER PRIVAT", own);
    const b = await add(sql, h, "MUSTER GEMISCHT", mixed);
    expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(false);
    for (const f of [own, mixed]) expect(await mayProcess(pool, h, f)).toBe(false);
    expect(sent.length).toBe(0);

    // The admin's own switch does nothing for hans's documents.
    expect((await call("gina", "PUT", "/household/inference/me", { enabled: true })).status).toBe(200);
    expect(await mayProcess(pool, h, own)).toBe(false);
    expect((await call("gina", "GET", "/household")).json.inference).toMatchObject({ enabled: true, mine: true });
    expect((await call("hans", "GET", "/household")).json.inference).toMatchObject({ enabled: true, mine: false });
    expect(await app(sql, false)("hans", "PUT", "/household/inference/me", { enabled: true })).toMatchObject({ status: 409, json: { code: "not_configured" } });
    expect(await call("hans", "PUT", "/household/inference/me", { enabled: 1 })).toMatchObject({ status: 400 });

    expect((await call("hans", "PUT", "/household/inference/me", { enabled: true })).status).toBe(200);
    for (const f of [own, mixed]) expect(await mayProcess(pool, h, f)).toBe(true);
    // Opting out after the claim stops the call.
    const revoking: Record<string, LlmHandler> = {
      probe: async (run, j, inf) => {
        await call("hans", "PUT", "/household/inference/me", { enabled: false });
        await handlers.probe!(run, j, inf);
      },
    };
    expect(await runLlmJob(pool, inference, gate(), revoking)).toBe(true);
    expect(sent.length).toBe(0);
    expect(await job(sql, a)).toMatchObject({ status: "queued", attempts: 0 });
    await call("hans", "PUT", "/household/inference/me", { enabled: true });
    await due(sql);
    while (await runLlmJob(pool, inference, gate(), handlers));
    for (const id of [a, b]) expect(await job(sql, id)).toMatchObject({ status: "done" });
    expect(sent.length).toBe(2);

    // Removed and added again: consent starts over.
    await call("gina", "DELETE", `/household/members/${hans.userId}`);
    expect(await mayProcess(pool, h, own)).toBe(false);
    await call("gina", "POST", "/household/members", { username: "hans" });
    expect(await mayProcess(pool, h, own)).toBe(false);
  });

  test("a file without clean bookings needs its uploader, and a parsed private account its owner", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const admin = await asOwner(sql, "jana");
    await asOwner(sql, "kurt");
    await call("jana", "POST", "/household/members", { username: "kurt" });
    const kurt = await asOwner(sql, "kurt");
    const h = admin.householdId;
    await call("jana", "PUT", "/household/inference", { enabled: true });
    const kurts = (enabled: boolean) => call("kurt", "PUT", "/household/inference/me", { enabled });
    const janas = (enabled: boolean) => call("jana", "PUT", "/household/inference/me", { enabled });
    const may = (f: string) => mayProcess(pool, h, f);

    const scan = await upload(sql, "kurt"); // never parsed
    const review = await file(sql, "kurt"); // has bookings, but did not reconcile as a whole
    await sql`update parses set status = 'review' where file_id = ${review}`;
    const evidence = await upload(sql, "kurt"); // parsed fine, books nothing
    await parsed(sql, h, evidence, "ok", { kind: "evidence" });
    for (const f of [scan, review, evidence]) expect(await may(f)).toBe(false);
    await janas(true); // not the uploader
    for (const f of [scan, review, evidence]) expect(await may(f)).toBe(false);
    await kurts(true);
    for (const f of [scan, review, evidence]) expect(await may(f)).toBe(true);

    // Nobody to ask: not sent.
    await sql`update files set uploaded_by = null where id = ${scan}`;
    expect(await may(scan)).toBe(false);

    // Uploaded by jana, but the parse read the number of kurt's private account.
    await sql`insert into accounts (household_id, kind, number, private_to) values (${h}, 'account', 'CH11PRIVATE', ${kurt.userId})`;
    await kurts(false);
    for (const summary of [{ account: "CH11PRIVATE" }, { readAccount: "ch11 private" }, { account: "CH00OTHER", accounts: ["CH00OTHER", "CH11PRIVATE"] }]) {
      const f = await upload(sql, "jana");
      await parsed(sql, h, f, "review", summary);
      expect({ summary, may: await may(f) }).toEqual({ summary, may: false });
      await kurts(true);
      expect({ summary, may: await may(f) }).toEqual({ summary, may: true });
      await kurts(false);
    }
  });

  test("an evidence parse keeps the account it read, so a private account's closing needs its owner", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const admin = await asOwner(sql, "lena");
    await asOwner(sql, "marc");
    await call("lena", "POST", "/household/members", { username: "marc" });
    const marc = await asOwner(sql, "marc");
    const h = admin.householdId;
    await call("lena", "PUT", "/household/inference", { enabled: true });
    await call("lena", "PUT", "/household/inference/me", { enabled: true });
    await sql`insert into accounts (household_id, kind, number, private_to) values (${h}, 'account', 'CH22 PRIVATE', ${marc.userId}), (${h}, 'card', '000011112222', ${marc.userId})`;
    for (const [doc, account] of [["tax_interest", "CH22PRIVATE"], ["kk_interest", "000011112222"]] as const)
      for (const ocr of [false, true]) {
        const f = await upload(sql, "lena");
        await parseAs(sql, f, closing(doc, account), ocr);
        await call("marc", "PUT", "/household/inference/me", { enabled: false });
        expect({ doc, ocr, may: await mayProcess(pool, h, f) }).toEqual({ doc, ocr, may: false });
        await call("marc", "PUT", "/household/inference/me", { enabled: true });
        expect({ doc, ocr, may: await mayProcess(pool, h, f) }).toEqual({ doc, ocr, may: true });
      }
  });

  test("a parse stored before the consent keys denies until the file is parsed again", async () => {
    const { sql, app: pool } = db();
    const call = app(sql, true);
    const h = (await asOwner(sql, "nina")).householdId;
    await call("nina", "PUT", "/household/inference", { enabled: true });
    await call("nina", "PUT", "/household/inference/me", { enabled: true });

    const f = await upload(sql, "nina");
    await parseAs(sql, f, closing("tax_interest", "CH33NINA"));
    expect(await mayProcess(pool, h, f)).toBe(true);
    await sql`update parses set consent_keys = false where file_id = ${f}`; // as migration 020 leaves old rows
    expect(await mayProcess(pool, h, f)).toBe(false);
    await parseAs(sql, f, closing("tax_interest", "CH33NINA"));
    expect(await mayProcess(pool, h, f)).toBe(true);

    // The other ways a parse is written mark it too: no parser, OCR, a statement, camt.053.
    const none = await upload(sql, "nina");
    await parseFile(sql, none, async () => ({ pdf: { ...pdf, words: [] }, ocr: false }));
    const camt = await upload(sql, "nina");
    await sql`update files set kind = 'camt053' where id = ${camt}`;
    await parseFile(sql, camt);
    for (const id of [none, camt]) {
      expect((await sql`select consent_keys from parses where file_id = ${id} and current`)[0]!.consent_keys).toBe(true);
      expect(await mayProcess(pool, h, id)).toBe(true);
    }
  });

  test("repeated 429 and 503 back off further each time, up to hours, and stay free", async () => {
    const { sql, app: pool } = db();
    await sql`delete from jobs`;
    const call = app(sql, true);
    const h = (await asOwner(sql, "olga")).householdId;
    await call("olga", "PUT", "/household/inference", { enabled: true });
    const id = await add(sql, h, "MUSTER OLGA", await file(sql, "olga"));
    const delays: number[] = [];
    for (let i = 0; i < 12; i++) {
      chat = i % 2 ? 503 : 429;
      await due(sql);
      expect(await runLlmJob(pool, inference, gate(), handlers)).toBe(true);
      delays.push((await sql`select round(extract(epoch from run_after - updated_at))::int as s from jobs where id = ${id}`)[0]!.s as number);
    }
    expect(delays.slice(0, 4)).toEqual([30, 60, 120, 240]);
    expect(delays.slice(-2)).toEqual([14400, 14400]); // four hours
    expect(await job(sql, id)).toMatchObject({ status: "queued", attempts: 0 });
    // Another kind of failure ends the run of busy answers.
    chat = 500;
    await due(sql);
    await runLlmJob(pool, inference, gate(), handlers);
    chat = 429;
    await due(sql);
    await runLlmJob(pool, inference, gate(), handlers);
    expect((await sql`select round(extract(epoch from run_after - updated_at))::int as s from jobs where id = ${id}`)[0]!.s).toBe(30);
    chat = 200;
  });

  test("a job that keeps failing while the provider answers spends its attempts and does not hold up the queue", async () => {
    const { sql, app: pool } = db();
    await sql`delete from jobs`;
    const call = app(sql, true);
    const h = (await asOwner(sql, "ida")).householdId;
    await call("ida", "PUT", "/household/inference", { enabled: true });
    const poison = await add(sql, h, "poison", await file(sql, "ida"));
    const fine = await add(sql, h, "fine", await file(sql, "ida"));
    const failing: Record<string, LlmHandler> = {
      probe: async (run, j, inf) => {
        chat = j.payload.text === "poison" ? 500 : 200;
        await handlers.probe!(run, j, inf);
      },
    };
    const one = gate();
    expect(await runLlmJob(pool, inference, one, failing)).toBe(true);
    expect(await job(sql, poison)).toMatchObject({ status: "queued", attempts: 1 });
    // Due again, but behind the job that has been waiting longer.
    await sql`update jobs set run_after = now() - interval '1 second' where id = ${fine}`;
    await sql`update jobs set run_after = now() where id = ${poison}`;
    expect(await runLlmJob(pool, inference, one, failing)).toBe(true);
    expect(await job(sql, fine)).toMatchObject({ status: "done" });
    for (let i = 0; i < 4; i++) { // max_attempts is 5
      await due(sql);
      expect(await runLlmJob(pool, inference, one, failing)).toBe(true);
    }
    expect(await job(sql, poison)).toMatchObject({ status: "failed", attempts: 5 });
    chat = 200;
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
