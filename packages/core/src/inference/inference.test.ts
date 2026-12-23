import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anthropic, BadAnswer, Busy, checkShape, Gate, inferenceConfigFromEnv, inferenceTargetFromEnv, MAX_RESPONSE_BYTES, inferenceFromEnv, ollama, openai, Unavailable, type Inference, type JsonSchema, type ProviderConfig, type Request } from "./index";

// Every provider here is an in-process fake: no real one is ever called. Synthetic data only.

type Seen = { method: string; path: string; headers: Headers; body: any };
let seen: Seen[] = [];
let respond: (s: Seen) => Response | Promise<Response> = () => new Response("{}");
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const text = await req.text();
    const s = { method: req.method, path: new URL(req.url).pathname, headers: req.headers, body: text ? JSON.parse(text) : undefined };
    seen.push(s);
    return respond(s);
  },
});
afterAll(() => server.stop(true));
beforeEach(() => void (seen = []));

const baseUrl = `http://127.0.0.1:${server.port}`;
const SCHEMA: JsonSchema = {
  type: "object",
  properties: { merchant: { type: "string" }, total: { type: "integer" } },
  required: ["merchant", "total"],
  additionalProperties: false,
};
const GOOD = JSON.stringify({ merchant: "Pizzeria Roma", total: 2450 });
const req = (over: Partial<Request> = {}): Request => ({ system: "Read the receipt.", prompt: "<document>MUSTER ANNA</document>", schema: SCHEMA, maxTokens: 500, signal: new AbortController().signal, ...over });
const png = { mime: "image/png" as const, bytes: new Uint8Array([1, 2, 3]) };
const cfg: ProviderConfig = { baseUrl, model: "text-model", visionModel: "vision-model", apiKey: "test-key" };
const live = () => new AbortController().signal;

type Provider = { name: string; make: (c: ProviderConfig) => Inference; path: string; reply: (text: string) => object; truncated: object; refused: object };
const OPENAI: Provider = {
  name: "openai",
  make: openai,
  path: "/v1/chat/completions",
  reply: (text) => ({ model: "m-1", choices: [{ finish_reason: "stop", message: { content: text } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
  truncated: { choices: [{ finish_reason: "length", message: { content: GOOD } }] },
  refused: { choices: [{ finish_reason: "stop", message: { refusal: "no", content: null } }] },
};
const ANTHROPIC: Provider = {
  name: "anthropic",
  make: anthropic,
  path: "/v1/messages",
  reply: (text) => ({ model: "m-1", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text }], usage: { input_tokens: 7, output_tokens: 3 } }),
  truncated: { stop_reason: "max_tokens", content: [{ type: "text", text: GOOD }] },
  refused: { stop_reason: "refusal", content: [] },
};
const OLLAMA: Provider = {
  name: "ollama",
  make: ollama,
  path: "/api/chat",
  reply: (text) => ({ model: "m-1", done: true, done_reason: "stop", message: { content: text }, prompt_eval_count: 7, eval_count: 3 }),
  truncated: { done: true, done_reason: "length", message: { content: GOOD } },
  refused: { done: true, done_reason: "stop", message: { content: "I cannot help with that." } },
};

for (const p of [OPENAI, ANTHROPIC, OLLAMA]) {
  describe(`${p.name} adapter`, () => {
    const inf = p.make(cfg);

    test("complete: the answer, the model and the token counts", async () => {
      respond = () => Response.json(p.reply(GOOD));
      expect(await inf.complete(req())).toEqual({ json: { merchant: "Pizzeria Roma", total: 2450 }, model: "m-1", inputTokens: 7, outputTokens: 3 });
      expect(seen[0]!.path).toBe(p.path);
      expect(seen[0]!.body.model).toBe("text-model");
      // Document text is in the user turn, never in the system instruction; no tools are offered.
      expect(seen[0]!.body.system ?? seen[0]!.body.messages[0].content).toBe("Read the receipt.");
      expect(seen[0]!.body).not.toHaveProperty("tools");
    });

    test("every failure of the answer is BadAnswer, without quoting it", async () => {
      const bad = [p.reply("Pizzeria Roma, 24.50"), p.reply('{"merchant":"Pizzeria Roma","total":24.5}'), p.reply('{"merchant":"Pizzeria Roma"}'), p.reply(""), p.truncated, p.refused, {}];
      for (const body of bad) {
        respond = () => Response.json(body);
        const e = await inf.complete(req()).catch((x) => x);
        expect(e).toBeInstanceOf(BadAnswer);
        expect(e.message).not.toContain("Roma");
      }
      respond = () => new Response("<html>MUSTER ANNA</html>");
      expect(await inf.complete(req()).catch((x) => x)).toBeInstanceOf(BadAnswer);
    });

    test("status codes: transient and configuration errors are Unavailable, a rejected request is BadAnswer", async () => {
      for (const [status, type] of [[401, Unavailable], [403, Unavailable], [404, Unavailable], [429, Busy], [500, Unavailable], [502, Unavailable], [503, Busy], [529, Busy], [400, BadAnswer], [413, BadAnswer]] as const) {
        respond = () => new Response("echo MUSTER ANNA", { status });
        const e = await inf.complete(req()).catch((x) => x);
        expect(e).toBeInstanceOf(type);
        expect(e instanceof Busy).toBe(type === Busy);
        expect(e.message).toBe(`the inference provider answered ${status}`);
        expect(await inf.available(live())).toBe(false);
      }
    });

    test("a response over the size cap is dropped as BadAnswer", async () => {
      respond = () => new Response(JSON.stringify({ ...p.reply(GOOD), padding: "x".repeat(MAX_RESPONSE_BYTES) }));
      const e = await inf.complete(req()).catch((x) => x);
      expect(e).toBeInstanceOf(BadAnswer);
      expect(e.message).toContain("too large");
    });

    test("a redirect is not followed, so nothing goes to another address", async () => {
      respond = (s) => (s.path === "/elsewhere" ? Response.json(p.reply(GOOD)) : new Response(null, { status: 307, headers: { location: "/elsewhere" } }));
      expect(await inf.complete(req()).catch((x) => x)).toBeInstanceOf(Unavailable);
      expect(seen.map((s) => s.path)).not.toContain("/elsewhere");
    });

    test("timeout, abort and a server that is not there are Unavailable", async () => {
      respond = async () => {
        await Bun.sleep(200);
        return Response.json(p.reply(GOOD));
      };
      expect(await p.make({ ...cfg, timeoutMs: 20 }).complete(req()).catch((x) => x)).toBeInstanceOf(Unavailable);
      expect(await inf.complete(req({ signal: AbortSignal.abort() })).catch((x) => x)).toBeInstanceOf(Unavailable);
      const gone = p.make({ ...cfg, baseUrl: "http://127.0.0.1:1" });
      expect(await gone.complete(req()).catch((x) => x)).toBeInstanceOf(Unavailable);
      expect(await gone.available(live())).toBe(false);
    });

    test("vision uses the vision model and exists only when one is configured", async () => {
      respond = () => Response.json(p.reply(GOOD));
      await inf.vision!(req(), [png]);
      expect(seen[0]!.body.model).toBe("vision-model");
      expect(JSON.stringify(seen[0]!.body)).toContain("AQID"); // the image, base64
      expect(p.make({ ...cfg, visionModel: undefined }).vision).toBeUndefined();
    });
  });
}

describe("wire format", () => {
  test("openai", async () => {
    respond = () => Response.json(OPENAI.reply(GOOD));
    await openai(cfg).vision!(req(), [png]);
    const s = seen[0]!;
    expect(s.headers.get("authorization")).toBe("Bearer test-key");
    expect(s.body.max_tokens).toBe(500);
    expect(s.body.response_format).toEqual({ type: "json_schema", json_schema: { name: "answer", strict: true, schema: SCHEMA } });
    expect(s.body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,AQID" } });

    respond = () => Response.json({ data: [{ id: "text-model" }, { id: "vision-model" }] });
    expect(await openai(cfg).available(live())).toBe(true);
    respond = () => Response.json({ data: [{ id: "text-model" }] });
    expect(await openai(cfg).available(live())).toBe(false);
  });

  test("anthropic", async () => {
    respond = () => Response.json(ANTHROPIC.reply(GOOD));
    await anthropic(cfg).vision!(req(), [png]);
    const s = seen[0]!;
    expect(s.headers.get("x-api-key")).toBe("test-key");
    expect(s.headers.get("anthropic-version")).toBe("2026-10-21");
    expect(s.headers.get("authorization")).toBeNull();
    expect(s.body.max_tokens).toBe(500);
    expect(s.body.output_config).toEqual({ format: { type: "json_schema", schema: SCHEMA } });
    expect(s.body.messages[0].content[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } });
    for (const k of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) expect(s.body).not.toHaveProperty(k);

    seen = [];
    respond = () => Response.json({ id: "x" });
    expect(await anthropic(cfg).available(live())).toBe(true);
    expect(seen.map((x) => `${x.method} ${x.path}`)).toEqual(["GET /v1/models/text-model", "GET /v1/models/vision-model"]);
  });

  test("ollama", async () => {
    respond = () => Response.json(OLLAMA.reply(GOOD));
    await ollama({ ...cfg, apiKey: undefined }).vision!(req(), [png]);
    const s = seen[0]!;
    expect(s.headers.get("authorization")).toBeNull();
    expect(s.body).toMatchObject({ stream: false, format: SCHEMA, options: { num_predict: 500 } });
    expect(s.body.messages[1].images).toEqual(["AQID"]);

    seen = [];
    expect(await ollama(cfg).available(live())).toBe(true);
    expect(seen.map((x) => [x.path, x.body.model])).toEqual([["/api/show", "text-model"], ["/api/show", "vision-model"]]);
  });
});

describe("configuration", () => {
  const set = { FINANCE_LLM_PROVIDER: "ollama", FINANCE_LLM_BASE_URL: "http://ollama:11434/", FINANCE_LLM_MODEL: "m" };

  test("off by default, and whenever the provider is none or empty", () => {
    expect(inferenceFromEnv({})).toBeNull();
    for (const FINANCE_LLM_PROVIDER of ["", "none"]) expect(inferenceFromEnv({ ...set, FINANCE_LLM_PROVIDER })).toBeNull();
  });

  test("a half-set or wrong configuration stops the start", () => {
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_PROVIDER: "gpt" })).toThrow("FINANCE_LLM_PROVIDER");
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_MODEL: "" })).toThrow("FINANCE_LLM_MODEL");
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_BASE_URL: "" })).toThrow("FINANCE_LLM_BASE_URL");
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_PROVIDER: "openai", FINANCE_LLM_BASE_URL: undefined })).toThrow("FINANCE_LLM_BASE_URL");
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_PROVIDER: "anthropic" })).toThrow("FINANCE_LLM_API_KEY");
    for (const FINANCE_LLM_BASE_URL of ["ollama:11434", "file:///etc", "http://user:pw@ollama", "http://ollama/?k=1", "nonsense"])
      expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_BASE_URL })).toThrow("FINANCE_LLM_BASE_URL");
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_API_KEY: "a", FINANCE_LLM_API_KEY_FILE: "/x" })).toThrow("only one");
    expect(() => inferenceFromEnv({ ...set, FINANCE_LLM_API_KEY_FILE: "/does/not/exist" })).toThrow("cannot read");
  });

  test("a key put into _FILE by mistake is not printed", () => {
    let message = "";
    try {
      inferenceFromEnv({ ...set, FINANCE_LLM_API_KEY_FILE: "sk-test-not-a-path" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("cannot read FINANCE_LLM_API_KEY_FILE");
    expect(message).not.toContain("sk-test");
  });

  test("the target (what the backend reads) needs no key and never reads one", () => {
    const env = { FINANCE_LLM_PROVIDER: "anthropic", FINANCE_LLM_MODEL: "m", FINANCE_LLM_API_KEY_FILE: "/does/not/exist" };
    expect(inferenceTargetFromEnv(env)).toEqual({ provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "m", visionModel: undefined });
    expect(inferenceTargetFromEnv({})).toBeNull();
  });

  test("addresses and keys", () => {
    expect(inferenceConfigFromEnv(set)).toMatchObject({ provider: "ollama", baseUrl: "http://ollama:11434", model: "m", visionModel: undefined, apiKey: undefined });
    const file = join(mkdtempSync(join(tmpdir(), "llm-")), "key");
    writeFileSync(file, "from-file\n");
    expect(inferenceConfigFromEnv({ FINANCE_LLM_PROVIDER: "anthropic", FINANCE_LLM_MODEL: "m", FINANCE_LLM_API_KEY_FILE: file })).toMatchObject({ baseUrl: "https://api.anthropic.com", apiKey: "from-file" });
    expect(inferenceConfigFromEnv({ ...set, FINANCE_LLM_PROVIDER: "openai", FINANCE_LLM_BASE_URL: "https://llm.example.com/v1/" })!.baseUrl).toBe("https://llm.example.com");
    expect(inferenceFromEnv(set)!.id).toBe("ollama");
  });
});

test("the gate caches the answer, closes on trip and treats a failing check as closed", async () => {
  let now = 0;
  let up: boolean | Error = true;
  let checks = 0;
  const gate = new Gate(async () => {
    checks++;
    if (up instanceof Error) throw up;
    return up;
  }, 30_000, () => now);
  expect(await gate.open()).toBe(true);
  up = false;
  expect(await gate.open()).toBe(true);
  expect(checks).toBe(1);
  now = 30_000;
  expect(await gate.open()).toBe(false);
  up = true;
  now = 60_000;
  expect(await gate.open()).toBe(true);
  up = false; // recheck asks now, whatever is cached
  expect(await gate.recheck()).toBe(false);
  expect(await gate.open()).toBe(false);
  now = 90_000;
  up = true;
  expect(await gate.open()).toBe(true);
  gate.trip(); // closed without asking
  expect(await gate.open()).toBe(false);
  now = 120_000;
  up = new Error("boom");
  expect(await gate.open()).toBe(false);
  expect(checks).toBe(6);
});

test("the schema check", () => {
  const s: JsonSchema = { type: "array", items: { anyOf: [{ type: "null" }, { type: "string", enum: ["CHF"] }, { type: "boolean" }, { type: "number" }] } };
  expect(checkShape([null, "CHF", true, 1.5], s)).toBeUndefined();
  for (const v of [{}, ["EUR"], [{}], [Number.NaN]]) expect(checkShape(v, s)).toBeString();
  expect(checkShape(JSON.parse('{"merchant":"a","total":1,"__proto__":1}'), SCHEMA)).toBeString();
  expect(checkShape({ merchant: "a", total: 2 ** 60 }, SCHEMA)).toBeString();
});
