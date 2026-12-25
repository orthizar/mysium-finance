// What a phone sends, read by one small fixed parser per source (RFC 0010). No floats, no model,
// and nothing of the request is logged or kept beyond the parsed fields.

export interface PhoneEvent {
  source: "wallet";
  occurredAt: Date;
  /** The day on the phone, from the offset it sent. */
  date: string;
  /** Rappen, negative: money out. */
  amount: bigint;
  currency: string;
  merchant: string;
  card: string;
}

const SYMBOLS: Record<string, string> = { "Fr.": "CHF", "€": "EUR", $: "USD", "£": "GBP" };
const UNIT = String.raw`(?:[A-Z]{3}|Fr\.|€|\$|£)`;
// Thousands may be grouped with an apostrophe or a space; cents follow a dot or a comma, at most two.
const AMOUNT = new RegExp(String.raw`^(${UNIT})?\s*(\d{1,3}(?:['’\s]\d{3})+|\d{1,9})(?:[.,](\d{1,2}))?\s*(${UNIT})?$`, "u");

/** "12.50", "CHF 1'234.50", "12,50 €" to Rappen and the currency the text names, if any. Zero and anything unclear: undefined. */
export function parseAmount(s: unknown): { rappen: bigint; currency?: string } | undefined {
  if (typeof s !== "string" || s.length > 30) return undefined;
  const m = AMOUNT.exec(s.trim());
  if (!m || (m[1] && m[4])) return undefined;
  const rappen = BigInt(m[2]!.replace(/['’\s]/g, "")) * 100n + BigInt((m[3] ?? "").padEnd(2, "0"));
  const unit = m[1] ?? m[4];
  return rappen > 0n && rappen <= 100_000_000_00n ? { rappen, currency: unit && (SYMBOLS[unit] ?? unit) } : undefined;
}

const text = (v: unknown, max: number) => (v === undefined || v === null ? "" : typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : undefined);

const WHEN = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** A Wallet transaction, or undefined when it is not one that can be read. */
export function parseWallet(b: Record<string, unknown>, now = Date.now()): PhoneEvent | undefined {
  const when = typeof b.occurredAt === "string" ? WHEN.exec(b.occurredAt) : null;
  const occurredAt = new Date(when ? when[0] : NaN);
  // A retry may arrive late; nothing arrives from the future or from long ago.
  if (!when || Number.isNaN(occurredAt.getTime()) || occurredAt.getTime() > now + 86_400_000 || occurredAt.getTime() < now - 90 * 86_400_000) return undefined;
  if (new Date(`${when[1]}T00:00:00Z`).toISOString().slice(0, 10) !== when[1]) return undefined;
  const amount = parseAmount(b.amount);
  const named = text(b.currency, 8)?.toUpperCase();
  if (!amount || named === undefined || (named && !/^[A-Z]{3}$/.test(named)) || (named && amount.currency && named !== amount.currency)) return undefined;
  const merchant = text(b.merchant, 200);
  const card = text(b.card, 100);
  if (merchant === undefined || card === undefined) return undefined;
  return { source: "wallet", occurredAt, date: when[1]!, amount: -amount.rappen, currency: named || amount.currency || "CHF", merchant, card };
}

export const PARSERS = { wallet: parseWallet };

/** The key of a request that names none: the same content is the same request. */
export const contentKey = (e: PhoneEvent) =>
  new Bun.CryptoHasher("sha256").update(JSON.stringify([e.source, e.occurredAt.toISOString(), e.amount.toString(), e.currency, e.merchant, e.card])).digest("hex");
