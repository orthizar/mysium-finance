import { readFileSync } from "node:fs";
import { anthropic } from "./anthropic";
import type { Inference, ProviderId } from "./contract";
import type { ProviderConfig } from "./http";
import { ollama } from "./ollama";
import { openai } from "./openai";

export * from "./contract";
export { Gate } from "./gate";
export { checkShape } from "./validate";
export { CALL_TIMEOUT_MS, MAX_RESPONSE_BYTES, type ProviderConfig } from "./http";
export { anthropic, ollama, openai };

type Env = Record<string, string | undefined>;

const ADAPTERS: Record<ProviderId, (cfg: ProviderConfig) => Inference> = { openai, anthropic, ollama };

/** Where the environment sends documents: everything but the key, so a process that makes no call needs none. */
export function inferenceTargetFromEnv(env: Env = process.env): { provider: ProviderId; baseUrl: string; model: string; visionModel?: string } | null {
  const provider = env.FINANCE_LLM_PROVIDER || "none"; // compose passes empty strings
  if (provider === "none") return null;
  if (provider !== "openai" && provider !== "anthropic" && provider !== "ollama")
    throw new Error(`FINANCE_LLM_PROVIDER must be "none", "openai", "anthropic" or "ollama", not "${provider}"`);
  const need = (name: string, value = env[name]) => {
    if (!value) throw new Error(`${name} is not set (required with FINANCE_LLM_PROVIDER=${provider})`);
    return value;
  };
  // No default address for openai or ollama: where documents go is the operator's explicit choice.
  const raw = env.FINANCE_LLM_BASE_URL || (provider === "anthropic" ? "https://api.anthropic.com" : need("FINANCE_LLM_BASE_URL"));
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("FINANCE_LLM_BASE_URL is not a URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error("FINANCE_LLM_BASE_URL must be a plain http(s) URL (no credentials, query or fragment)");
  let baseUrl = url.href.replace(/\/+$/, "");
  if (provider !== "ollama") baseUrl = baseUrl.replace(/\/v1$/, ""); // the adapter adds it
  return { provider, baseUrl, model: need("FINANCE_LLM_MODEL"), visionModel: env.FINANCE_LLM_VISION_MODEL || undefined };
}

/** The configuration with the key, or null when inference is off (the default). */
export function inferenceConfigFromEnv(env: Env = process.env): (ProviderConfig & { provider: ProviderId }) | null {
  const target = inferenceTargetFromEnv(env);
  if (!target) return null;
  const apiKey = secret(env, "FINANCE_LLM_API_KEY");
  if (target.provider === "anthropic" && !apiKey) throw new Error("FINANCE_LLM_API_KEY is not set (required with FINANCE_LLM_PROVIDER=anthropic)");
  return { ...target, apiKey };
}

/** The adapter the environment names, or null. Throws on a half-set configuration, so a process fails at startup. */
export function inferenceFromEnv(env: Env = process.env): Inference | null {
  const cfg = inferenceConfigFromEnv(env);
  return cfg && ADAPTERS[cfg.provider](cfg);
}

/** `NAME`, or the trimmed contents of the file `NAME_FILE` names, or undefined. Errors never carry the value. */
function secret(env: Env, name: string): string | undefined {
  const value = env[name];
  const file = env[`${name}_FILE`];
  if (value && file) throw new Error(`set only one of ${name} and ${name}_FILE`);
  if (value || !file) return value || undefined;
  let read: string;
  try {
    read = readFileSync(file, "utf8").trim();
  } catch (e) {
    // The code only: the message quotes the path, which is the key itself if it was put in the wrong variable.
    throw new Error(`cannot read ${name}_FILE (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  if (!read) throw new Error(`${name}_FILE names an empty file`);
  return read;
}
