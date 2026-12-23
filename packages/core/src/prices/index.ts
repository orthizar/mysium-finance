// Prices for valuing holdings (RFC 0007). Unit prices are exact decimal strings in CHF, never floats;
// values are computed in SQL and are integer Rappen.
import { parseCsvRows } from "../parsers/csv";

export * from "./kraken";

/** A price in CHF for one unit of an instrument: `isin:CH…` or `crypto:BTC`. */
export interface PriceRow {
  instrument: string;
  date: string; // YYYY-MM-DD
  price: string;
}

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const COIN = /^[A-Z0-9]{1,12}$/;

/** `isin:…` or `crypto:…`; a bare ISIN is accepted. Undefined when it is neither. */
export function instrumentOf(s: string): string | undefined {
  const [head, ...rest] = s.trim().split(":");
  if (!rest.length) return ISIN.test(head!.toUpperCase()) ? `isin:${head!.toUpperCase()}` : undefined;
  const id = rest.join(":").trim().toUpperCase();
  const kind = head!.toLowerCase();
  if (kind === "isin") return ISIN.test(id) ? `isin:${id}` : undefined;
  return kind === "crypto" && COIN.test(id) ? `crypto:${id}` : undefined;
}

/** A positive decimal as text ("1'234.50" allowed): below a thousand million, at most 10 digits after the point. */
export function priceText(s: string): string | undefined {
  const t = s.trim().replace(/(?<=\d)['’](?=\d{3}(?!\d))/g, "");
  if (!/^\d{1,9}(\.\d{1,10})?$/.test(t) || !/[1-9]/.test(t)) return undefined;
  return t;
}

/** ISO or DD.MM.YYYY, a real calendar date, not after `today` (a typo in the future would freeze the value). */
export function priceDate(s: string, today: string): string | undefined {
  const t = s.trim();
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(t);
  const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : t;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso && iso <= today ? iso : undefined;
}

export const MAX_PRICE_ROWS = 5000;

/**
 * A price CSV: header `instrument,date,price` (`,` or `;`), an optional `currency` column that must
 * say CHF. All or nothing: `badLines` lists what was refused (1-based, the header is line 1), and
 * `problem` says when the file as a whole was.
 */
export function parsePriceCsv(src: string, today: string): { rows: PriceRow[]; badLines: number[]; problem?: "unreadable" | "too_many_rows" } {
  const text = src.replace(/^﻿/, "");
  const delimiter = (text.split("\n", 1)[0] ?? "").includes(";") ? ";" : ",";
  let parsed: string[][];
  try {
    parsed = parseCsvRows(text, delimiter);
  } catch {
    return { rows: [], badLines: [], problem: "unreadable" }; // a quote that never closes: the file is cut off
  }
  const [header, ...body] = parsed;
  const names = (header ?? []).map((h) => h.trim().toLowerCase());
  const [i, d, p, c] = ["instrument", "date", "price", "currency"].map((n) => names.indexOf(n)) as [number, number, number, number];
  if (i < 0 || d < 0 || p < 0) return { rows: [], badLines: [1] };
  if (body.filter((cells) => cells.some((x) => x.trim())).length > MAX_PRICE_ROWS) return { rows: [], badLines: [], problem: "too_many_rows" };
  const rows = new Map<string, PriceRow>();
  const badLines: number[] = [];
  body.forEach((cells, n) => {
    if (cells.every((x) => !x.trim())) return;
    const instrument = instrumentOf(cells[i] ?? "");
    const date = priceDate(cells[d] ?? "", today);
    const price = priceText(cells[p] ?? "");
    if (!instrument || !date || !price || (c >= 0 && (cells[c] ?? "").trim().toUpperCase() !== "CHF")) badLines.push(n + 2);
    else rows.set(`${instrument}|${date}`, { instrument, date, price }); // the last line for a day wins
  });
  return { rows: [...rows.values()], badLines };
}

const DAY = 86_400_000;
/** How old a price may be before it is marked stale. */
export const STALE_AFTER = { kraken: 60 * 60_000, cryptoEntered: 2 * DAY, fund: 8 * DAY };

/** A Kraken price ages from the fetch; a statement, manual or CSV price from the day it is for. */
export function isStale(p: { instrument: string; source: string; date: string; fetchedAt?: Date | null }, now: Date): boolean {
  if (p.source === "kraken") return !p.fetchedAt || now.getTime() - p.fetchedAt.getTime() > STALE_AFTER.kraken;
  const age = now.getTime() - Date.parse(`${p.date}T00:00:00Z`);
  return age >= (p.instrument.startsWith("crypto:") ? STALE_AFTER.cryptoEntered : STALE_AFTER.fund);
}

/** FINANCE_PRICES_CRYPTO: off (default) or kraken. Anything else stops the start. */
export function cryptoSetting(env: Record<string, string | undefined> = process.env): "off" | "kraken" {
  const v = env.FINANCE_PRICES_CRYPTO?.trim() || "off";
  if (v !== "off" && v !== "kraken") throw new Error(`refusing to start: FINANCE_PRICES_CRYPTO must be "off" or "kraken"`);
  return v;
}

/** The calendar day in Zurich: what "today" means for a price. */
export const zurichDay = (now: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
