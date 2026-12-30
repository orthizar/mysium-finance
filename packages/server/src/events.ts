// What a phone sends, read by one small fixed parser per source (RFC 0010). No floats, no model,
// and nothing of the request is logged or kept beyond the parsed fields. A text that is not one of
// the known wordings is not guessed at.

/**
 * What a notification reports. `card` and `payment` are a purchase as it happens (by card, by
 * TWINT), `debit` and `credit` the account saying money moved (hours to days later, without a
 * counterpart), `name` who sent the money a `credit` is about to report, `card_credit` that one's own
 * card was paid off. The last two book nothing. A Wallet payment has none.
 */
export type Notice = "card" | "payment" | "debit" | "credit" | "name" | "card_credit";

export interface PhoneEvent {
  source: "wallet" | "notification";
  notice?: Notice;
  occurredAt: Date;
  /** The day on the phone, from the offset it sent. */
  date: string;
  /** Rappen, negative: money out. Zero only for a `name`; a `card_credit`'s is what was paid. */
  amount: bigint;
  currency: string;
  merchant: string;
  /** What is assigned to an account in Settings: the card, the account or the app. */
  card: string;
  /** Tells two notifications apart that read the same; only its hash is kept. */
  text?: string;
}

const SYMBOLS: Record<string, string> = { "Fr.": "CHF", "€": "EUR", $: "USD", "£": "GBP" };
const UNIT = String.raw`(?:[A-Z]{3}|Fr\.|€|\$|£)`;
// Thousands may be grouped with an apostrophe or a space; cents follow a dot or a comma, at most two.
const NUMBER = String.raw`(?:\d{1,3}(?:['’\s]\d{3})+|\d{1,9})(?:[.,]\d{1,2})?`;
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

function when(v: unknown, now: number): { occurredAt: Date; date: string } | undefined {
  const m = typeof v === "string" ? WHEN.exec(v) : null;
  const occurredAt = new Date(m ? m[0] : NaN);
  // A retry may arrive late; nothing arrives from the future or from long ago.
  if (!m || Number.isNaN(occurredAt.getTime()) || occurredAt.getTime() > now + 86_400_000 || occurredAt.getTime() < now - 90 * 86_400_000) return undefined;
  if (new Date(`${m[1]}T00:00:00Z`).toISOString().slice(0, 10) !== m[1]) return undefined;
  return { occurredAt, date: m[1]! };
}

/** A Wallet transaction (the Transaction automation), or undefined when it cannot be read. */
export function parseWallet(b: Record<string, unknown>, now = Date.now()): PhoneEvent | undefined {
  const at = when(b.occurredAt, now);
  const amount = parseAmount(b.amount);
  const named = text(b.currency, 8)?.toUpperCase();
  if (!at || !amount || named === undefined || (named && !/^[A-Z]{3}$/.test(named)) || (named && amount.currency && named !== amount.currency)) return undefined;
  const merchant = text(b.merchant, 200);
  const card = text(b.card, 100);
  if (merchant === undefined || card === undefined) return undefined;
  return { source: "wallet", ...at, amount: -amount.rappen, currency: named || amount.currency || "CHF", merchant, card };
}

/** A notification's parts, as the automation forwards them. */
interface Message {
  title: string;
  subtitle: string;
  body: string;
}
/** What one wording says: the fields of an event, or nothing worth recording. */
type Reading = Pick<PhoneEvent, "source" | "notice" | "amount" | "currency" | "merchant" | "card"> | "ignored" | undefined;

const MONEY = String.raw`([A-Z]{3}) (${NUMBER})`;
const money = (currency: string, number: string, sign: 1n | -1n) => {
  const amount = parseAmount(`${currency} ${number}`);
  return amount && { amount: sign * amount.rappen, currency: amount.currency! };
};

const CARD_DEBIT = new RegExp(String.raw`^${MONEY} have been charged to card (\d{4})\. (.+?)\.?$`, "u");
// The balance is matched so that the wording is known, and not read.
const BOOKED = new RegExp(String.raw`^A (debit|credit) of ${MONEY} has been booked to the account (.{1,60}?)\. Current balance: [A-Z]{3} -?${NUMBER}-?\.?$`, "u");

function postfinance({ title, body }: Message): Reading {
  if (title === "PostFinance Card Debit") {
    const m = CARD_DEBIT.exec(body);
    const value = m && money(m[1]!, m[2]!, -1n);
    return value ? { source: "notification", notice: "card", ...value, merchant: m[4]!.slice(0, 200), card: `Card ${m[3]}` } : undefined;
  }
  if (title === "Debit booked" || title === "Credit received") {
    const notice = title === "Debit booked" ? "debit" : "credit";
    const m = BOOKED.exec(body);
    const value = m && m[1] === notice && money(m[2]!, m[3]!, notice === "debit" ? -1n : 1n);
    return value ? { source: "notification", notice, ...value, merchant: "", card: `Account ${m[4]}` } : undefined;
  }
  // Paying one's own card is neither income nor spending: its amount tells the debit that paid it.
  if (title === "Credit card credit") {
    const m = CARD_CREDIT.exec(body);
    const value = m && money(m[1]!, m[2]!, 1n);
    return value ? { source: "notification", notice: "card_credit", ...value, merchant: "", card: "" } : undefined;
  }
  // An eBill announced is not yet paid.
  if (title === "eBill: new invoice" && body.startsWith("A new invoice from ")) return "ignored";
  return undefined;
}

const CARD_CREDIT = new RegExp(String.raw`^Due to a payment of ${MONEY} received, `, "u");

const SENT = /^(.{1,100}?) has sent money\.$/u;
const PAID = new RegExp(String.raw`^The (?:automated )?payment of ${MONEY} to (.+?) was successful\.?$`, "u");

function twint({ title, body }: Message): Reading {
  if (title === "") {
    const m = SENT.exec(body);
    return m ? { source: "notification", notice: "name", amount: 0n, currency: "CHF", merchant: m[1]!, card: "" } : undefined;
  }
  // The title begins with a check mark.
  if (title.replace(/^[^\p{L}]+/u, "") !== "Payment successful") return undefined;
  const m = PAID.exec(body);
  const value = m && money(m[1]!, m[2]!, -1n);
  return value ? { source: "notification", notice: "payment", ...value, merchant: m[3]!.slice(0, 200), card: "TWINT" } : undefined;
}

/** The Wallet app's own notification: the card, "merchant' town, canton", the amount. */
function walletNotice({ title, subtitle, body }: Message): Reading {
  const amount = parseAmount(body);
  return amount && title && subtitle ? { source: "wallet", amount: -amount.rappen, currency: amount.currency ?? "CHF", merchant: subtitle.slice(0, 200), card: title.slice(0, 100) } : undefined;
}

/** By the sending app's name, in lower case. */
export const PARSERS = { wallet: walletNotice, postfinance, twint };

/** The source a request names, or undefined when there is no parser for it. */
export function sourceOf(v: unknown): keyof typeof PARSERS | undefined {
  const name = typeof v === "string" ? v.trim().toLowerCase() : "";
  return Object.hasOwn(PARSERS, name) ? (name as keyof typeof PARSERS) : undefined;
}

/**
 * A request's event, "ignored" for a known message that records nothing, or undefined when it is not
 * understood. A `wallet` request with an `amount` is the Transaction automation's.
 */
export function parseEvent(b: Record<string, unknown>, now = Date.now()): PhoneEvent | "ignored" | undefined {
  const source = sourceOf(b.source);
  if (!source) return undefined;
  if (source === "wallet" && b.amount !== undefined) return parseWallet(b, now);
  const title = text(b.title, 200);
  const subtitle = text(b.subtitle, 200);
  const body = text(b.body, 1000);
  const at = when(b.occurredAt, now);
  if (title === undefined || subtitle === undefined || !body || !at) return undefined;
  const read = PARSERS[source]({ title, subtitle, body });
  return read && read !== "ignored" ? { ...read, ...at, text: `${title}\n${subtitle}\n${body}` } : read;
}

/**
 * The key of a request that names none: the same content is the same request. A notification's text
 * can hold a balance, so its hash is keyed with a server secret and cannot be tried out.
 */
export function contentKey(e: PhoneEvent, secret: string) {
  const hash = e.text ? new Bun.CryptoHasher("sha256", secret) : new Bun.CryptoHasher("sha256");
  return hash.update(JSON.stringify([e.source, e.occurredAt.toISOString(), e.amount.toString(), e.currency, e.merchant, e.card, ...(e.text ? [e.text] : [])])).digest("hex");
}
