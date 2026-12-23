import { BadAnswer, type Image, type Inference, type Request, type Result } from "./contract";
import { base64, call, count, reachable, type ProviderConfig } from "./http";
import { answer } from "./validate";

/** Ollama's native chat API. A key is only for a reverse proxy in front of it. */
export function ollama(cfg: ProviderConfig): Inference {
  const headers: Record<string, string> = cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {};

  async function ask(model: string, req: Request, images: Image[]): Promise<Result> {
    const body = await call(`${cfg.baseUrl}/api/chat`, {
      headers,
      signal: req.signal,
      timeoutMs: cfg.timeoutMs,
      body: {
        model,
        stream: false,
        format: req.schema,
        options: { num_predict: req.maxTokens },
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.prompt, ...(images.length ? { images: images.map((i) => base64(i.bytes)) } : {}) },
        ],
      },
    });
    if (body.done !== true || body.done_reason === "length") throw new BadAnswer("the answer is incomplete");
    return answer(body.message?.content, req.schema, { model: String(body.model ?? model), inputTokens: count(body.prompt_eval_count), outputTokens: count(body.eval_count) });
  }

  const vision = cfg.visionModel;
  return {
    id: "ollama",
    complete: (req) => ask(cfg.model, req, []),
    vision: vision ? (req, images) => ask(vision, req, images) : undefined,
    // `show` answers 404 for a model that is not pulled, without loading one.
    available: (signal) =>
      reachable(async () => {
        for (const m of new Set([cfg.model, vision ?? cfg.model])) await call(`${cfg.baseUrl}/api/show`, { headers, body: { model: m }, signal });
        return true;
      }),
  };
}
