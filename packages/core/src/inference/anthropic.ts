import { BadAnswer, type Image, type Inference, type Request, type Result } from "./contract";
import { base64, call, count, reachable, type ProviderConfig } from "./http";
import { answer } from "./validate";

const VERSION = "2026-10-21";

/**
 * The Anthropic Messages API over `fetch` (RFC 0006: no SDK). Nothing model-specific is sent (no
 * thinking, effort or sampling settings), so any configured model with structured outputs works;
 * `maxTokens` also covers what the model thinks before it answers.
 */
export function anthropic(cfg: ProviderConfig): Inference {
  const headers = { "anthropic-version": VERSION, "x-api-key": cfg.apiKey ?? "" };

  async function ask(model: string, req: Request, images: Image[]): Promise<Result> {
    const body = await call(`${cfg.baseUrl}/v1/messages`, {
      headers,
      signal: req.signal,
      timeoutMs: cfg.timeoutMs,
      body: {
        model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: [
          {
            role: "user",
            content: [
              ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: base64(i.bytes) } })),
              { type: "text", text: req.prompt },
            ],
          },
        ],
        output_config: { format: { type: "json_schema", schema: req.schema } },
      },
    });
    // Anything but a finished turn (refusal, max_tokens, a pause) is no answer, whatever text came with it.
    if (body.stop_reason !== "end_turn") throw new BadAnswer(body.stop_reason === "refusal" ? "the model refused" : "the answer is incomplete");
    const text = Array.isArray(body.content) ? body.content.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("") : "";
    return answer(text, req.schema, { model: String(body.model ?? model), inputTokens: count(body.usage?.input_tokens), outputTokens: count(body.usage?.output_tokens) });
  }

  const vision = cfg.visionModel;
  return {
    id: "anthropic",
    complete: (req) => ask(cfg.model, req, []),
    vision: vision ? (req, images) => ask(vision, req, images) : undefined,
    available: (signal) =>
      reachable(async () => {
        for (const m of new Set([cfg.model, vision ?? cfg.model])) await call(`${cfg.baseUrl}/v1/models/${encodeURIComponent(m)}`, { headers, signal });
        return true;
      }),
  };
}
