import { BadAnswer, type Image, type Inference, type Request, type Result } from "./contract";
import { base64, call, count, reachable, type ProviderConfig } from "./http";
import { answer } from "./validate";

/** Chat Completions, as OpenAI and compatible servers speak it. */
export function openai(cfg: ProviderConfig): Inference {
  const headers: Record<string, string> = cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {};
  // OpenAI's newer models reject `max_tokens`; many compatible servers know only that one.
  const limit = new URL(cfg.baseUrl).hostname === "api.openai.com" ? "max_completion_tokens" : "max_tokens";

  async function ask(model: string, req: Request, images: Image[]): Promise<Result> {
    const content = images.length
      ? [{ type: "text", text: req.prompt }, ...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${base64(i.bytes)}` } }))]
      : req.prompt;
    const body = await call(`${cfg.baseUrl}/v1/chat/completions`, {
      headers,
      signal: req.signal,
      timeoutMs: cfg.timeoutMs,
      body: {
        model,
        [limit]: req.maxTokens,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content },
        ],
        response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: req.schema } },
      },
    });
    const choice = body.choices?.[0];
    if (choice?.message?.refusal) throw new BadAnswer("the model refused");
    if (choice?.finish_reason !== "stop") throw new BadAnswer("the answer is incomplete");
    return answer(choice.message?.content, req.schema, { model: String(body.model ?? model), inputTokens: count(body.usage?.prompt_tokens), outputTokens: count(body.usage?.completion_tokens) });
  }

  const vision = cfg.visionModel;
  return {
    id: "openai",
    complete: (req) => ask(cfg.model, req, []),
    vision: vision ? (req, images) => ask(vision, req, images) : undefined,
    available: (signal) =>
      reachable(async () => {
        const { data } = await call(`${cfg.baseUrl}/v1/models`, { headers, signal });
        const ids = new Set((data as { id?: unknown }[]).map((m) => m.id));
        return ids.has(cfg.model) && (!vision || ids.has(vision));
      }),
  };
}
