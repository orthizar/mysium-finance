import { Gate, jobs, ollama, type Extracted, type ParsedDoc } from "@finance/core";
import { afterAll, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, appOf, asOwner, hid, integration, ownerMiddleware, parseFile } from "./int-support";
import { providerInfo, runLlmJob } from "./llm";
import { householdRoutes } from "./routes/household";
import { money } from "./routes/money";
import { suggestionRoutes } from "./routes/suggestions";
import { suggestCategories, suggestExtraction } from "./suggest";

// Issue #24. The provider is an in-process fake; MUSTER ANNA, Muster names, an example IBAN.

let reply: unknown = {};
const sent: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname === "/api/show") return new Response("{}");
    sent.push(await req.text());
    return Response.json({ model: "m", done: true, done_reason: "stop", message: { content: JSON.stringify(reply) } });
  },
});
afterAll(() => server.stop(true));

const env = { FINANCE_LLM_PROVIDER: "ollama", FINANCE_LLM_BASE_URL: `http://127.0.0.1:${server.port}`, FINANCE_LLM_MODEL: "m" };
const inference = ollama({ baseUrl: env.FINANCE_LLM_BASE_URL, model: "m" });

const word = (text: string, y: number) => ({ page: 1, text, x0: 60, y0: y, x1: 300, y1: y + 10 });
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [word("Anfangssaldo 1'000.00", 90), word("02.01.2025 Qqabc 25.50", 110), word("Schlusssaldo 974.50", 130)] }, ocr: false });
const statement = {
  kind: "account",
  account: "CH9300762011623852957",
  reconciled: true,
  checks: [{ name: "totals", ok: true, expected: 0, actual: 0 }],
  opening: 100000,
  closing: 97450,
  periodStart: "2025-01-01",
  periodEnd: "2025-01-31",
  txns: [{ date: "2025-01-02", amount: -2550, text: "Qqabc", details: [], boxes: [] }],
} as unknown as ParsedDoc;
const figures = { opening: 100000, closing: 97450, currency: "CHF", bookings: [{ date: "2025-01-02", amount: -2550, text: "Qqabc" }] };

integration("model suggestions (migration 025)", (database) => {
  const sql = () => database().sql;
  const app = (categoriesOn = true) => {
    const hono = new Hono<Env>();
    hono.use("*", ownerMiddleware(sql()));
    for (const r of [money(), suggestionRoutes(providerInfo(env), categoriesOn), householdRoutes(providerInfo(env))]) hono.route("/v1", r);
    return async (who: string, method: string, path: string, body?: unknown) => {
      const res = await hono.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any };
    };
  };
  const work = (on = true) => runLlmJob(appOf(sql()), inference, new Gate((s) => inference.available(s), 0), { "suggest-categories": suggestCategories(on), extract: suggestExtraction(extract) });
  const optIn = async (owner: string) => {
    expect((await app()(owner, "PUT", "/household/inference", { enabled: true })).status).toBe(200);
    expect((await app()(owner, "PUT", "/household/inference/me", { enabled: true })).status).toBe(200);
  };
  const upload = async (owner: string, parse: () => ParsedDoc | undefined) => {
    const id = await addFile(sql(), owner, `auszug-${owner}.pdf`, parse() ? "rep" : "unknown", "application/pdf", `${owner}-${parse() ? 1 : 2}`);
    await sql()`update files set uploaded_by = ${(await asOwner(sql(), owner)).userId} where id = ${id}`;
    await parseFile(sql(), id, extract, parse);
    return id;
  };
  const txns = (owner: string) => sql()`select id, category_id, category_source from transactions where household_id = ${hid(sql(), owner)}`;

  test("a category is suggested only with consent and the switch, and changes nothing until used", async () => {
    await upload("anna", () => statement);
    const [t] = await txns("anna");
    expect((await app(false)("anna", "GET", "/suggestions")).json).toMatchObject({ enabled: false });
    expect((await app(false)("anna", "POST", "/suggestions/categories")).status).toBe(409);
    expect(await app()("anna", "POST", "/suggestions/categories")).toMatchObject({ status: 409, json: { code: "not_allowed" } });
    expect(sent.length).toBe(0);
    await optIn("anna");
    expect((await app()("anna", "POST", "/suggestions/categories")).json).toMatchObject({ queued: 1 });
    reply = { answers: [{ n: 0, category: "personal.gifts" }] };
    expect(await work()).toBe(true);
    expect(sent.length).toBe(1);
    expect((await app()("anna", "GET", "/suggestions")).json.items).toEqual([{ transactionId: t!.id, category: "personal.gifts", model: "m" }]);
    expect((await txns("anna"))[0]).toMatchObject({ category_id: t!.category_id, category_source: null });
    // Another household sees none of it, and asked once is not asked again.
    expect((await app()("ben", "GET", "/suggestions")).json.items).toEqual([]);
    expect((await app()("anna", "POST", "/suggestions/categories")).json).toMatchObject({ queued: 0 });
    await app()("anna", "POST", `/transactions/${t!.id}/category`, { category: "personal.gifts" });
    expect((await app()("anna", "GET", "/suggestions")).json.items).toEqual([]);
  });

  test("a job queued before the switch went off sends nothing", async () => {
    await upload("cleo", () => statement);
    await optIn("cleo");
    await app()("cleo", "POST", "/suggestions/categories");
    const before = sent.length;
    expect(await work(false)).toBe(true);
    expect(sent.length).toBe(before);
  });

  test("an unknown layout is read for review and books nothing", async () => {
    const id = await upload("dora", () => undefined);
    expect((await app()("dora", "GET", `/files/${id}/extraction`)).json).toMatchObject({ canRead: "not_allowed", suggestion: null });
    expect((await app()("dora", "POST", `/files/${id}/extraction`)).status).toBe(409);
    await optIn("dora");
    expect((await app()("dora", "POST", `/files/${id}/extraction`)).status).toBe(200);
    reply = figures;
    expect(await work()).toBe(true);
    expect((await app()("dora", "GET", `/files/${id}/extraction`)).json.suggestion).toMatchObject({ reconciled: true, opening: 100000 });
    expect((await txns("dora")).length).toBe(0);
    expect((await sql()`select state from files where id = ${id}`)[0]!.state).not.toBe("parsed");
    expect((await app()("ben", "GET", `/files/${id}/extraction`)).status).toBe(404);
  });

  test("a withdrawn opt-in keeps a queued job waiting", async () => {
    const id = await upload("emil", () => undefined);
    await optIn("emil");
    await app()("emil", "POST", `/files/${id}/extraction`);
    await app()("emil", "PUT", "/household/inference/me", { enabled: false });
    const before = sent.length;
    expect(await work()).toBe(false);
    expect(sent.length).toBe(before);
    expect((await sql()`select status, attempts from jobs where kind = 'extract' and payload->>'fileId' = ${id}`)[0]).toMatchObject({ status: "queued", attempts: 0 });
    expect(await jobs.claimLlm(appOf(sql()), ["extract"])).toBeUndefined();
  });

  test("a document without a statement is finished after one call", async () => {
    const id = await upload("jan", () => undefined);
    await optIn("jan");
    await app()("jan", "POST", `/files/${id}/extraction`);
    reply = { ...figures, bookings: [] };
    const before = sent.length;
    expect(await work()).toBe(true);
    expect(sent.length).toBe(before + 1);
    expect((await sql()`select status from jobs where kind = 'extract' and payload->>'fileId' = ${id}`)[0]).toMatchObject({ status: "done" });
    expect((await app()("jan", "GET", `/files/${id}/extraction`)).json.suggestion).toMatchObject({ bookings: [] });
  });

  /** Another member of the household of `owner`, opted in. */
  async function member(owner: string, name: string) {
    const [u] = await sql()`insert into users (username) values (${name}) returning id`;
    await sql()`insert into memberships (household_id, user_id, role, llm_enabled) values (${hid(sql(), owner)}, ${u!.id}, 'member', true)`;
    return u!.id as string;
  }

  test("only jobs that can be claimed, for files the caller sees, are pending", async () => {
    const id = await upload("ida", () => statement);
    await optIn("ida");
    await app()("ida", "POST", "/suggestions/categories");
    const pending = async () => (await app()("ida", "GET", "/suggestions")).json.pending;
    expect(await pending()).toBe(1);
    await app()("ida", "PUT", "/household/inference", { enabled: false });
    expect(await pending()).toBe(0);
    await optIn("ida");
    expect(await pending()).toBe(1);
    await sql()`update files set private_to = ${await member("ida", "kim")} where id = ${id}`;
    expect(await pending()).toBe(0);
  });

  test("the measurement export holds one household's shared and own bookings that may be sent", async () => {
    await upload("lea", () => statement);
    await upload("max", () => statement);
    await optIn("lea");
    await optIn("max");
    const { userId: lea, householdId: household } = await asOwner(sql(), "lea");
    const add = async (text: string, privateTo: string) => {
      const file = await addFile(sql(), "lea", `${text}.pdf`, "rep", "application/pdf", text);
      await sql()`update files set private_to = ${privateTo}, uploaded_by = ${lea} where id = ${file}`;
      await sql()`insert into parses (household_id, file_id, parser, parser_version, status, consent_keys) values (${household}, ${file}, 'p', 'v', 'ok', true)`;
      const [a] = await sql()`insert into accounts (household_id, private_to, kind, number) values (${household}, ${privateTo}, 'account', ${text}) returning id`;
      await sql()`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, dedupe_key, category_id, category_source)
        values (${household}, ${privateTo}, ${a!.id}, ${file}, '2025-01-03', -100, ${text}, ${text}, 'personal.gifts', 'user')`;
    };
    await add("Muster Own", lea);
    await add("Muster Other", await member("lea", "nils"));
    await sql()`update transactions set category_id = 'personal.gifts', category_source = 'user' where household_id in (${household}, ${hid(sql(), "max")})`;
    const query = await Bun.file(new URL("../../core/scripts/export-bookings.sql", import.meta.url)).text();
    const run = async () =>
      (await sql().unsafe(query.replaceAll(":'household'", `'${household}'`).replaceAll(":'member'", `'${lea}'`))).map((r) => (Object.values(r)[0] as { text: string }).text).sort();
    expect(await run()).toEqual(["Muster Own", "Qqabc"]);
    await app()("lea", "PUT", "/household/inference/me", { enabled: false });
    expect(await run()).toEqual(["Qqabc"]);
    await app()("lea", "PUT", "/household/inference", { enabled: false });
    expect(await run()).toEqual([]);
  });
});
