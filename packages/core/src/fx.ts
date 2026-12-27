// Daily reference rates from Frankfurter (RFC 0012): free, without a key, self-hostable. A request
// carries a currency, a date range and the name of the rate source, nothing else.

/** CHF per one unit of the asked currency, as published on `date`. A decimal string. */
export interface FxRate {
  date: string;
  rate: string;
}

export interface FxSource {
  /** The rate publisher asked for, stored with each row. */
  provider: string;
  /** What was published from `from` to `to`, both included. */
  rates(currency: string, from: string, to: string, signal?: AbortSignal): Promise<FxRate[]>;
}

/** Errors carry fixed texts only, and start with "exchange rates:" (packages/server/src/job-problem.ts). */
export class FxError extends Error {
  constructor(why: string) {
    super(`exchange rates: ${why}`);
  }
}

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 30_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * FX_SYNC (`on`, the default, or `off`), FX_API_URL (default the public instance) and FX_PROVIDER
 * (default ECB). Anything that is not one of these stops the start.
 */
export function fxSettings(env: Record<string, string | undefined> = process.env): { sync: boolean; url: string; provider: string } {
  const sync = env.FX_SYNC?.trim() || "on";
  if (sync !== "on" && sync !== "off") throw new Error(`FX_SYNC must be on or off, not "${sync}"`);
  let url = env.FX_API_URL?.trim() || "https://api.frankfurter.dev";
  while (url.endsWith("/")) url = url.slice(0, -1);
  if (!/^https?:\/\/[^?#\s]+$/.test(url) || !URL.canParse(url)) throw new Error("FX_API_URL must be an http or https URL without a query");
  const provider = env.FX_PROVIDER?.trim() || "ECB";
  if (!/^[A-Za-z0-9_.-]{1,40}$/.test(provider)) throw new Error("FX_PROVIDER must be the key of one rate provider, such as ECB");
  return { sync: sync === "on", url, provider };
}

/** One rate of the answer, or undefined when it is not a positive rate of exactly this pair. */
function rateOf(x: unknown, currency: string, to: string): FxRate | undefined {
  const r = x as { date?: unknown; base?: unknown; quote?: unknown; rate?: unknown } | null;
  if (r?.base !== currency || r.quote !== "CHF" || typeof r.date !== "string" || !DAY.test(r.date) || r.date > to) return undefined;
  // What the column (10 decimals) keeps apart from zero, and well inside its range.
  return typeof r.rate === "number" && r.rate >= 1e-6 && r.rate < 1e9 ? { date: r.date, rate: String(r.rate) } : undefined;
}

export function frankfurterSource({ url, provider }: { url: string; provider: string }): FxSource {
  return {
    provider,
    async rates(currency, from, to, signal) {
      const query = new URLSearchParams({ providers: provider, base: currency, quotes: "CHF", from, to });
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      let body: string;
      try {
        const r = await fetch(`${url}/v2/rates?${query}`, { redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        if (!r.ok) throw new FxError(`the source answered HTTP ${r.status}`);
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
          if ((size += chunk.length) > MAX_BYTES) throw new FxError("the answer was too large");
          chunks.push(chunk);
        }
        body = new TextDecoder().decode(Buffer.concat(chunks));
      } catch (e) {
        throw e instanceof FxError ? e : new FxError("the source could not be reached");
      }
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        json = undefined;
      }
      const rows = Array.isArray(json) ? json.map((x) => rateOf(x, currency, to)) : [undefined];
      if (rows.includes(undefined)) throw new FxError("the answer was not understood");
      return rows as FxRate[];
    },
  };
}
