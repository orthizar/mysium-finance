import { BadAnswer, Busy, Unavailable } from "./contract";

/** Below the 10-minute job lease (jobs.ts), so a slow call ends before the job is handed out again. */
export const CALL_TIMEOUT_MS = 5 * 60_000;

/** Far above any answer or model list; a server that sends more is not read further. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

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
  let text: string | null = "";
  try {
    res = await fetch(url, {
      method: init.body === undefined ? "GET" : "POST",
      headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "error",
      signal: AbortSignal.any([init.signal, AbortSignal.timeout(init.timeoutMs ?? CALL_TIMEOUT_MS)]),
    });
    if (res.ok) text = await read(res);
    else await res.body?.cancel();
  } catch (e) {
    throw new Unavailable(`the inference provider could not be reached (${(e as Error).name})`);
  }
  if (!res.ok) {
    const msg = `the inference provider answered ${res.status}`;
    if ([429, 503, 529].includes(res.status)) throw new Busy(msg);
    if ([401, 403, 404, 408].includes(res.status) || res.status >= 500) throw new Unavailable(msg);
    throw new BadAnswer(msg);
  }
  if (text === null) throw new BadAnswer("the inference provider's response is too large");
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null) return body as Obj;
  } catch {
    // below
  }
  throw new BadAnswer("the inference provider did not answer with a JSON object");
}

/** The body as text, or null (and the connection dropped) once it passes the cap. Counted after decompression. */
async function read(res: Response): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) return null; // leaving the loop cancels the stream
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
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
