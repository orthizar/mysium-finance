/**
 * Model inference (RFC 0006): optional, off by default, and never a path to a booking. An answer is
 * untrusted data that a feature shows for review.
 */

/**
 * The part of JSON Schema all three providers accept for structured output, and all the host
 * validates (`checkShape` in ./validate). No numeric or length limits: a feature checks those itself.
 * Amounts are `integer` (Rappen).
 */
export type JsonSchema =
  | { type: "object"; properties: Record<string, JsonSchema>; required: string[]; additionalProperties: false; description?: string }
  | { type: "array"; items: JsonSchema; description?: string }
  | { type: "string"; enum?: string[]; description?: string }
  | { type: "integer" | "number" | "boolean" | "null"; description?: string }
  | { anyOf: JsonSchema[]; description?: string };

export interface Request {
  system: string;
  /** Document text goes here, delimited, never in `system`. */
  prompt: string;
  /** The answer must be JSON of this shape. */
  schema: JsonSchema;
  maxTokens: number;
  signal: AbortSignal;
}
export interface Image {
  mime: "image/png" | "image/jpeg";
  bytes: Uint8Array;
}
export interface Result {
  json: unknown;
  /** The model that answered, as the provider names it (recorded with what is derived from it). */
  model: string;
  inputTokens?: number;
  outputTokens?: number;
}
export type ProviderId = "openai" | "anthropic" | "ollama";
export interface Inference {
  id: ProviderId;
  complete(req: Request): Promise<Result>;
  /** Absent: no vision model is configured. */
  vision?(req: Request, images: Image[]): Promise<Result>;
  /** Cheap, no tokens spent. Never throws. */
  available(signal: AbortSignal): Promise<boolean>;
}

/** Network, timeout, 429, 5xx, 401/403, model not found: not an answer; try later. */
export class Unavailable extends Error {
  override name = "Unavailable";
}
/** Rate limit or overload (429, 503, 529): the provider asks to be called later, so no job is at fault. */
export class Busy extends Unavailable {
  override name = "Busy";
}
/** Refusal, truncation, invalid JSON, schema mismatch, a rejected request: an attempt is spent. */
export class BadAnswer extends Error {
  override name = "BadAnswer";
}
