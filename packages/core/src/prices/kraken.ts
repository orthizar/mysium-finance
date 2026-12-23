// Kraken's public ticker (no key). Both requests are made WITHOUT a `pair` parameter, so Kraken gets
// the server's address and nothing about which coins anybody holds. The host is fixed; `base` exists
// for the tests' in-process fake and is not configurable by an operator.

export interface PriceSource {
  id: "kraken";
  /** The last trade price in CHF of every coin whose CHF pair trades now, keyed by coin code ("BTC"). */
  latest(signal?: AbortSignal): Promise<Map<string, string>>;
}

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
/**
 * The ticker gives no time for the last trade, only how many there were in the last 24 hours. Under
 * one an hour on average the price may be far older than "fetched now" suggests, so it is left out.
 */
const MIN_TRADES_24H = 24;
/** Kraken's own codes for two coins. */
const ALIAS: Record<string, string> = { XBT: "BTC", XDG: "DOGE" };

/** Errors carry fixed texts only: they are shown to users. */
export class PriceError extends Error {}

async function get(base: string, path: string, signal?: AbortSignal): Promise<Record<string, any>> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let body: string;
  try {
    const r = await fetch(base + path, { redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!r.ok) throw new PriceError(`Kraken answered HTTP ${r.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      if ((size += chunk.length) > MAX_BYTES) throw new PriceError("Kraken's answer was too large");
      chunks.push(chunk);
    }
    body = new TextDecoder().decode(Buffer.concat(chunks));
  } catch (e) {
    throw e instanceof PriceError ? e : new PriceError("Kraken could not be reached");
  }
  let json: { error?: unknown; result?: unknown };
  try {
    json = JSON.parse(body);
  } catch {
    throw new PriceError("Kraken's answer was not understood");
  }
  if (!Array.isArray(json?.error) || json.error.length) throw new PriceError("Kraken reported an error");
  if (typeof json.result !== "object" || json.result === null) throw new PriceError("Kraken's answer was not understood");
  return json.result as Record<string, any>;
}

export function krakenSource(base = "https://api.kraken.com"): PriceSource {
  return {
    id: "kraken",
    async latest(signal) {
      // The pairs are read every time: a halted or delisted pair must stop counting at once.
      const coins = new Map<string, string>();
      for (const [key, p] of Object.entries(await get(base, "/0/public/AssetPairs", signal))) {
        const m = /^([A-Z0-9]{1,12})\/CHF$/.exec(String(p?.wsname));
        if (m && p?.status === "online") coins.set(key, ALIAS[m[1]!] ?? m[1]!);
      }
      if (!coins.size) throw new PriceError("Kraken's answer was not understood");
      const out = new Map<string, string>();
      for (const [key, t] of Object.entries(await get(base, "/0/public/Ticker", signal))) {
        const coin = coins.get(key);
        const last: unknown = t?.c?.[0];
        if (!coin || !(Number(t?.t?.[1]) >= MIN_TRADES_24H)) continue;
        // The literal text is kept: a price never passes through a float. What the column (10
        // decimals) would store as zero is not a price.
        if (typeof last === "string" && /^\d{1,12}(\.\d{1,12})?$/.test(last) && /[1-9]/.test(last.replace(/(\.\d{10}).*/, "$1"))) out.set(coin, last);
      }
      return out;
    },
  };
}
