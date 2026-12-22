import { BadAnswer, Unavailable } from "./contract";

/** Below the 10-minute job lease (jobs.ts), so a slow call ends before the job is handed out again. */
export const CALL_TIMEOUT_MS = 5 * 60_000;

/** What an adapter is built from (`inferenceFromEnv`). */
export interface ProviderConfig {
  /** No trailing slash, and without the path the adapter adds. */
  baseUrl: string;
  model: string;
  visionModel?: string;
  apiKey?: string;
  timeoutMs?: number;
}

type Obj = Record<string, any>;

/**
 * One JSON call. Redirects are refused: a document and a key go to the configured address or
 * nowhere. Errors carry the status only, never a response body (it may quote the request).
 */
export async function call(url: string, init: { headers?: Record<string, string>; body?: unknown; signal: AbortSignal; timeoutMs?: number }): Promise<Obj> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method: init.body === undefined ? "GET" : "POST",
      headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "error",
      signal: AbortSignal.any([init.signal, AbortSignal.timeout(init.timeoutMs ?? CALL_TIMEOUT_MS)]),
    });
    text = await res.text();
  } catch (e) {
    throw new Unavailable(`the inference provider could not be reached (${(e as Error).name})`);
  }
  if (!res.ok) {
    const msg = `the inference provider answered ${res.status}`;
    if ([401, 403, 404, 408, 429].includes(res.status) || res.status >= 500) throw new Unavailable(msg);
    throw new BadAnswer(msg);
  }
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null) return body as Obj;
  } catch {
    // below
  }
  throw new BadAnswer("the inference provider did not answer with a JSON object");
}

/** `probe` succeeded and said yes. */
export async function reachable(probe: () => Promise<boolean>): Promise<boolean> {
  try {
    return await probe();
  } catch {
    return false;
  }
}

export const base64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

/** Token counts as the provider reports them, when it does. */
export const count = (v: unknown): number | undefined => (Number.isSafeInteger(v) ? (v as number) : undefined);
