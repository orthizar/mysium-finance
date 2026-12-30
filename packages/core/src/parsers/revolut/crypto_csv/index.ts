import { isCurrency, type Currency } from "../../../currency";
import { check, evidence, total, type Check, type ParsedEvidence, type ParsedQuantity, type ParsedTrade } from "../../common";
import type { Parser } from "../../contract";
import { decodeCsv, parseCsvRows } from "../../csv";
import { enforce } from "../../host";

/**
 * Revolut's crypto CSV export (the app's transaction history). Evidence only: buys and sells become
 * trades, nothing becomes a booking. The export prints no totals and no account, so every row is
 * checked against itself and completeness cannot be checked (README).
 */
export const KIND = "revolut_crypto_csv";
/** The export names no holder: one depot, merged with the PDF statement's when read (routes/prices.ts). */
export const EXPORT_DEPOT = "Revolut Crypto";

const HEADER = "Symbol,Type,Quantity,Price,Value,Fees,Date";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** What each type does to the quantity held. Staking moves coins inside the holding (README). */
const TYPES: Record<string, { held: 1n | 0n | -1n; trade?: "buy" | "sell"; reward?: true }> = {
  Buy: { held: 1n, trade: "buy" },
  "Buy - Revolut X": { held: 1n, trade: "buy" },
  Sell: { held: -1n, trade: "sell" },
  "Sell - Revolut X": { held: -1n, trade: "sell" },
  Send: { held: -1n },
  "Staking reward": { held: 1n, reward: true },
  "Learn reward": { held: 1n, reward: true },
  Stake: { held: 0n },
  "Unstake possible": { held: 0n },
  /** US dollars paid into Revolut X: cash, no coin. */
  Other: { held: 0n },
};

/** Quantities are exact decimals, kept as bigint in units of 1e-10. */
const SCALE = 10_000_000_000n;

/** "1,234.5" → the value in 1e-10 and the places it is printed with. */
function decimal(s: string): { v: bigint; places: number } | undefined {
  const m = /^(\d{1,3}(?:,\d{3})+|\d{1,15})(?:\.(\d{1,10}))?$/.exec(s);
  if (!m) return undefined;
  const places = m[2]?.length ?? 0;
  return { v: BigInt(m[1]!.replace(/,/g, "")) * SCALE + BigInt((m[2] ?? "").padEnd(10, "0")), places };
}

const plain = (v: bigint): string => {
  const rest = String(v % SCALE).padStart(10, "0").replace(/0+$/, "");
  return `${v / SCALE}${rest ? `.${rest}` : ""}`;
};

/** "1,234.50 CHF" or "$1,234.50". */
function money(s: string): { v: bigint; places: number; currency: Currency } | undefined {
  const m = /^(?:\$([\d,.]+)|([\d,.]+) ([A-Z]{3}))$/.exec(s);
  const n = m ? decimal(m[1] ?? m[2]!) : undefined;
  const currency = m?.[1] !== undefined ? "USD" : m?.[3];
  return n && isCurrency(currency) ? { ...n, currency } : undefined;
}

/** Hundredths of the currency; only for an amount printed with two places. */
function minor(a: { v: bigint; places: number }): number | undefined {
  const n = Number(a.v / (SCALE / 100n));
  return a.places === 2 && Number.isSafeInteger(n) ? n : undefined;
}

/** "Jan 5, 2025, 9:05:00 AM" (a narrow no-break space before AM) → "2025-01-05T09:05:00". */
function moment(s: string): string | undefined {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2})[   ]?([AP]M)$/.exec(s);
  if (!m) return undefined;
  const [, mon, d, y, h, min, sec, half] = m;
  const month = MONTHS.indexOf(mon!) + 1;
  if (!month || +h! < 1 || +h! > 12 || +min! > 59 || +sec! > 59) return undefined;
  const day = `${y}-${String(month).padStart(2, "0")}-${d!.padStart(2, "0")}`;
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return undefined;
  return `${day}T${String((+h! % 12) + (half === "PM" ? 12 : 0)).padStart(2, "0")}:${min}:${sec}`;
}

/**
 * How far quantity × price is from the value, given that all three are rounded to what is printed:
 * 0 when they agree, else the excess in units of 1e-20.
 */
function excess(q: { v: bigint; places: number }, p: { v: bigint; places: number }, v: { v: bigint; places: number }): bigint {
  const half = (places: number) => (places >= 10 ? 0n : (5n * SCALE) / 10n ** BigInt(places + 1));
  const down = (x: { v: bigint; places: number }) => (x.v > half(x.places) ? x.v - half(x.places) : 0n);
  const low = down(q) * down(p);
  const high = (q.v + half(q.places)) * (p.v + half(p.places));
  const above = (v.v - half(v.places)) * SCALE - high;
  const below = low - (v.v + half(v.places)) * SCALE;
  return above > 0n ? above : below > 0n ? below : 0n;
}

/** The one documented tolerance (README): on "Revolut X" rows, whose value is the money that moved. */
const ROUNDING = "Revolut X orders: the printed value may be one cent off quantity × price";
/** One cent in the units of `excess`. */
const CENT = (SCALE / 100n) * SCALE;

export function isRevolutCryptoCsv(data: string | Uint8Array): boolean {
  const head = typeof data === "string" ? data.slice(0, 200) : decodeCsv(data.subarray(0, 200));
  return head.replace(/^﻿/, "").split(/\r?\n/, 1)[0] === HEADER;
}

interface Move {
  at: string;
  symbol: string;
  delta: bigint;
}

export function parseCryptoCsv(data: string | Uint8Array, allTime = false): ParsedEvidence {
  let all: string[][] = [];
  try {
    all = parseCsvRows(typeof data === "string" ? data : decodeCsv(data));
  } catch {
    // a quote that never closes: the file is cut off, and the header check fails
  }
  const rows = all.filter((r) => r.some((c) => c !== ""));
  const header = rows.shift()?.join(",") === HEADER;
  const unreadable: string[] = [];
  const wrong: string[] = [];
  let rounded = 0;
  const trades: ParsedTrade[] = [];
  const moves: Move[] = [];
  const rewards = new Map<string, bigint>();
  const seen = new Map<string, number>();
  const count = { buys: 0, sells: 0, sends: 0, stakes: 0, rewards: 0, fundings: 0, foreignTrades: 0 };
  let first: string | undefined;
  let last: string | undefined;

  rows.forEach((r, i) => {
    const line = i + 2;
    const [symbol = "", type = "", qs = "", ps = "", vs = "", fs = "", ds = ""] = r;
    const t = Object.hasOwn(TYPES, type) ? TYPES[type] : undefined;
    const at = moment(ds);
    const bad = (why: string) => void unreadable.push(`row ${line}: ${why}`);
    if (!t) return bad(`unknown type "${type.slice(0, 40)}"`);
    if (r.length !== 7 || !at || !/^[A-Z0-9]{1,12}$/.test(symbol)) return bad("symbol, date or number of columns not understood");
    const q = decimal(qs);
    const p = money(ps);
    const v = money(vs);
    const f = money(fs);
    if ((qs && !q) || (ps && !p) || (vs && !v) || (fs && !f)) return bad("a number or amount not understood");

    if (type === "Other") {
      if (!isCurrency(symbol) || q || p || !v || v.currency !== symbol || minor(v) === undefined) return bad("not a cash movement of the expected form");
      count.fundings++;
    } else {
      if (!q) return bad("no quantity");
      if (t.reward && (p || v || f)) return bad("a reward with an amount");
      if (t.trade && !(p && v && f)) return bad("a trade without price, value and fees");
    }
    first = !first || at < first ? at : first;
    last = !last || at > last ? at : last;
    if (q && t.held) moves.push({ at, symbol, delta: t.held * q.v });
    if (t.reward) {
      count.rewards++;
      rewards.set(symbol, (rewards.get(symbol) ?? 0n) + q!.v);
    }
    if (type === "Send") count.sends++;
    if (type === "Stake" || type === "Unstake possible") count.stakes++;

    if (!q || !p || !v) return;
    if (p.currency !== v.currency || (f && f.currency !== v.currency)) return bad("price, value and fees in different currencies");
    const gross = minor(v);
    const fee = f ? minor(f) : 0;
    if (gross === undefined || fee === undefined) return bad("an amount without two decimals");
    const off = excess(q, p, v);
    if (off > (type.endsWith(" - Revolut X") ? CENT : 0n)) return void wrong.push(`row ${line}`);
    if (off > 0n) rounded++; // the printed value is what is imported
    if (!t.trade) return;

    count[t.trade === "buy" ? "buys" : "sells"]++;
    if (v.currency !== "CHF") count.foreignTrades++;
    const trade: ParsedTrade = {
      kind: t.trade,
      date: at.slice(0, 10),
      isin: `crypto:${symbol}`,
      name: symbol,
      exactUnits: plain(q.v),
      exactPrice: plain(p.v),
      currency: v.currency,
      gross,
      commission: fee,
      tax: 0,
      total: t.trade === "buy" ? -(gross + fee) : gross - fee,
    };
    // Two fills alike to the second are two trades; an overlapping export numbers them the same way.
    const key = [trade.kind, at, symbol, trade.exactUnits, trade.total, trade.currency].join("|");
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    trades.push({ ...trade, ref: `${at}#${n}` });
  });

  // Running quantity per coin, oldest first; what happened in the same second is taken together.
  moves.sort((a, b) => a.at.localeCompare(b.at));
  const held = new Map<string, bigint>();
  const negative = new Map<string, string>();
  moves.forEach((m, i) => {
    held.set(m.symbol, (held.get(m.symbol) ?? 0n) + m.delta);
    if (moves[i + 1]?.at === m.at) return;
    for (const [symbol, units] of held) if (units < 0n && !negative.has(symbol)) negative.set(symbol, m.at.slice(0, 10));
  });

  const checks: Check[] = [
    check("the header of a Revolut crypto export", 1, header ? 1 : 0, "count"),
    check(unreadable.length ? `every row is understood (${unreadable.slice(0, 3).join("; ")})` : "every row is understood", 0, unreadable.length, "count"),
    // The export prints no totals: each row against its own figures is all there is (README).
    total(wrong.length ? `quantity × price = value in every row (${wrong.slice(0, 5).join(", ")})` : "quantity × price = value in every row", 0, wrong.length, "count"),
    check("the export has rows", 1, rows.length ? 1 : 0, "count"),
    { name: `Revolut X rows within one cent (${rounded} used it)`, expected: 0, actual: rounded ? 1 : 0, unit: "money", ok: true, tolerance: { rappen: 1, reason: ROUNDING } },
  ];
  let quantities: ParsedQuantity[] = [];
  if (allTime) {
    const where = [...negative].map(([symbol, day]) => `${symbol} on ${day}`).join(", ");
    checks.push(check(negative.size ? `no coin goes below zero (${where}: this is not an all-time export, or a movement is missing; untick "all-time export")` : "no coin goes below zero", 0, negative.size, "count"));
    quantities = [...held]
      .filter(([, units]) => units > 0n)
      .map(([symbol, units]) => ({ date: last!.slice(0, 10), isin: `crypto:${symbol}`, name: symbol, units: plain(units) }));
  }

  const fields: Record<string, number | string> = {
    periodStart: first?.slice(0, 10) ?? "",
    periodEnd: last?.slice(0, 10) ?? "",
    rows: rows.length,
    ...count,
    rounded,
    // The time of the last row: which of two all-time exports is the newer one.
    lastRow: last ?? "",
  };
  for (const [symbol, units] of [...rewards].sort(([a], [b]) => a.localeCompare(b))) fields[`reward:${symbol}`] = plain(units);
  // Says that holdings were derived, also when every coin was sold.
  if (allTime) fields.holdings = quantities.length;

  return evidence(KIND, checks, { date: last?.slice(0, 10), account: EXPORT_DEPOT, fields, trades, quantities });
}

export const parser: Parser<ParsedEvidence> = {
  id: "revolut.crypto_csv",
  kind: KIND,
  input: "text",
  institution: "Revolut",
  country: "CH",
  docType: "evidence",
  detect: ({ data }) => (data !== undefined && isRevolutCryptoCsv(data) ? { confidence: 0.9, reason: "the export's header" } : null),
  parse: ({ data, allTime }) => parseCryptoCsv(data ?? "", allTime),
};

/** The export under the host rules. Never throws on a file with the header. */
export const parseRevolutCryptoCsv = (data: string | Uint8Array, allTime = false): ParsedEvidence => enforce(parser.parse({ name: "", mime: "text/csv", data, allTime }));
