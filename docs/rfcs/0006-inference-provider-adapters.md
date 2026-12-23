# RFC 0006: Inference provider adapters

- Status: Accepted (2026-12-22)
- Author: AI-drafted (Claude Code), for maintainer review
- Date: 2026-12-22
- Roadmap issue: #22
- Milestone: 0.7

## Summary

One small interface (`complete`, `vision`, `available`) with three adapters: OpenAI-compatible,
Anthropic Messages and Ollama. It is configured by environment variables and off by default. The
worker claims `llm` jobs only while the provider answers. Model output is a suggestion that lands
in review; it never creates bookings. No new runtime dependency: the adapters use `fetch`.

## Motivation

Receipts, photos and unknown layouts (RFC 0004) need a model, and ROADMAP says inference is
optional and not tied to one provider. `jobs.requires = 'llm'` already exists, but nothing claims
those jobs. Without a contract, each feature would pick its own SDK and its own failure handling.

## Design

```ts
// packages/core/src/inference/contract.ts
export interface Request {
  system: string;
  prompt: string;           // document text goes here, delimited, never in `system`
  schema: JsonSchema;       // the answer must be JSON of this shape
  maxTokens: number;
  signal: AbortSignal;
}
export interface Image { mime: "image/png" | "image/jpeg"; bytes: Uint8Array }
export interface Result { json: unknown; model: string; inputTokens?: number; outputTokens?: number }
export interface Inference {
  id: "openai" | "anthropic" | "ollama";
  complete(req: Request): Promise<Result>;
  vision?(req: Request, images: Image[]): Promise<Result>;   // absent: no vision model configured
  available(signal: AbortSignal): Promise<boolean>;          // cheap, no tokens spent
}
export class Unavailable extends Error {}   // network, timeout, 429, 5xx, 401/403, model not found
export class BadAnswer extends Error {}     // refusal, truncation, invalid JSON, schema mismatch
export function inferenceFromEnv(): Inference | null;
```

| Adapter | Call | Structured output | Images |
|---|---|---|---|
| `openai` | `POST {base}/v1/chat/completions` | `response_format` | `image_url` with a base64 data URL |
| `anthropic` | `POST {base}/v1/messages` | `output_config.format` (JSON schema) | image content blocks |
| `ollama` | `POST {base}/api/chat`, `stream: false` | `format` (JSON schema) | `images` (base64) |

Sources: [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs),
[Ollama chat](https://docs.ollama.com/api/chat),
[Ollama OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility).

- **The host validates every answer** against the schema, whatever the provider promises.
  Compatible servers differ in what they enforce (Ollama's compatibility page lists
  `response_format` but does not confirm JSON schema), and Anthropic documents that newer models
  may not always match a schema.
- **Images only.** PDFs are rasterised with the `pdftoppm` already used for OCR, and HEIC goes
  through `heif-convert`, with the same size limits. No adapter sends a PDF.
- **Configuration** (`.env.example`): `FINANCE_LLM_PROVIDER` (`none` default), `FINANCE_LLM_BASE_URL`,
  `FINANCE_LLM_MODEL`, `FINANCE_LLM_VISION_MODEL`, `FINANCE_LLM_API_KEY` or `_FILE`. A half-set
  configuration stops the start, as storage does.
- **Availability gate.** A second loop in the worker, separate from the `cpu` loop, checks
  `available()` (cached 30 s) before claiming. While it is false, nothing is claimed, so jobs wait
  without spending attempts. `Unavailable` during a call uses `jobs.fail(..., spend = false)` and
  trips the gate. `BadAnswer` spends an attempt. The call timeout stays below the 10-minute lease.
- **Provenance.** Each answer records provider, model and a prompt version with the parse, so it
  can be re-run or discarded. No migration is needed for the adapters themselves.

Numbers still reconcile because this RFC adds no path to bookings. A feature that wants to book
from a model answer needs its own gate and RFC (see RFC 0009 for the bar set for OCR).

## Security and privacy

With a hosted provider, document text and images, including account numbers, names and receipts,
leave the machine. That is why the default is `none`, and why the settings page and `.env.example`
must say where data goes. The base URL comes only from the environment, never from a request.
Keys are never logged; prompts and answers are not logged. Documents are untrusted input: no
tools are offered to the model, and its answer is only schema-checked data shown for review.
Tests use a fake server and synthetic documents; no real document or live key is needed.

## Alternatives considered

- **Vendor SDKs or an abstraction library.** Three HTTP calls do not justify the dependencies.
- **Only OpenAI-compatible.** Covers many servers, but issue #22 asks for all three, and native
  APIs give firmer structured output.
- **A provider per household, keys in the database.** Stores secrets and adds SSRF surface.
- **Fallback chain across providers.** Could silently send local-only data to a hosted service.

## Rollout and compatibility

Additive. Existing instances see no change. Unsetting the provider leaves `llm` jobs queued and
harmless. Each feature that uses a model is measured on held-out synthetic data first (AGENTS.md).

## Open questions

Decisions for the maintainer:

1. **Is the instance-wide setting enough consent**, or does each household opt in before its
   documents go to a provider? Proposed: a household switch, off by default, when the provider is
   configured.
2. **Which adapter ships first?** Proposed: Ollama (local, nothing leaves), then the other two.
3. **One provider for text and vision**, as proposed, or separate providers?

## Decision record

Accepted by the maintainer (2026-12-22) with a per-household opt-in in addition to the operator setting; other open decisions take the proposed option.
