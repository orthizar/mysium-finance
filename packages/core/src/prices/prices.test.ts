import { afterAll, describe, expect, test } from "bun:test";
import { cryptoSetting, instrumentOf, isStale, krakenSource, parsePriceCsv, priceDate, PriceError, priceText } from ".";

// An in-process stand-in for Kraken: no request leaves the machine. Synthetic numbers only.
const seen: string[] = [];
let ticker: unknown = {
  error: [],
  result: {
    XXBTZCHF: { c: ["50000.10000", "1"] },
    XTZCHF: { c: ["0.812300", "1"] },
    SOLCHF: { c: ["0.00000", "1"] },
    XXBTZEUR: { c: ["1.0", "1"] },
  },
};
let status = 200;
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const u = new URL(req.url);
    seen.push(u.pathname + u.search);
    if (status !== 200) return new Response("no", { status });
    if (u.pathname === "/0/public/AssetPairs")
      return Response.json({ error: [], result: { XXBTZCHF: { wsname: "XBT/CHF" }, XTZCHF: { wsname: "XTZ/CHF" }, SOLCHF: { wsname: "SOL/CHF" }, XXBTZEUR: { wsname: "XBT/EUR" } } });
    return typeof ticker === "string" ? new Response(ticker) : Response.json(ticker);
  },
});
afterAll(() => void fake.stop(true));
const base = `http://127.0.0.1:${fake.port}`;

describe("Kraken", () => {
  test("asks for every pair, never for particular coins, and keeps the literal text", async () => {
    const quotes = await krakenSource(base).latest();
    expect([...quotes]).toEqual([["BTC", "50000.10000"], ["XTZ", "0.812300"]]); // zero and non-CHF are dropped
    expect(seen).toEqual(["/0/public/AssetPairs", "/0/public/Ticker"]);
  });

  test("failures are errors with fixed texts, never empty prices", async () => {
    const k = krakenSource(base);
    status = 503;
    await expect(k.latest()).rejects.toThrow(new PriceError("Kraken answered HTTP 503"));
    status = 200;
    const good = ticker;
    ticker = { error: ["EGeneral:secret detail"] };
    await expect(k.latest()).rejects.toThrow("Kraken reported an error");
    ticker = "<html>";
    await expect(k.latest()).rejects.toThrow("not understood");
    ticker = good;
    await expect(krakenSource("http://127.0.0.1:1").latest()).rejects.toThrow("Kraken could not be reached");
  });
});

describe("entered prices", () => {
  test("instruments, prices and dates are strict", () => {
    expect(instrumentOf("ch0000000001")).toBe("isin:CH0000000001");
    expect(instrumentOf("crypto:btc")).toBe("crypto:BTC");
    for (const s of ["BTC", "isin:XX", "fund:CH0000000001", "crypto:BTC:x", ""]) expect(instrumentOf(s)).toBeUndefined();
    expect(priceText("1'234.50")).toBe("1234.50");
    expect(priceText("0.0000081")).toBe("0.0000081");
    for (const s of ["0", "0.00", "-1", "1,5", "1e3", "1'23.00", "", "1234567890123"]) expect(priceText(s)).toBeUndefined();
    expect(priceDate("31.01.2025", "2025-02-01")).toBe("2025-01-31");
    for (const s of ["2025-02-30", "2025-02-02", "1.1.2025"]) expect(priceDate(s, "2025-02-01")).toBeUndefined();
  });

  test("CSV is all or nothing and names the bad lines", () => {
    const ok = parsePriceCsv("﻿instrument;date;price\nCH0000000001;31.01.2025;101.25\ncrypto:BTC;2025-01-31;50000\n\n", "2025-02-01");
    expect(ok).toEqual({ rows: [{ instrument: "isin:CH0000000001", date: "2025-01-31", price: "101.25" }, { instrument: "crypto:BTC", date: "2025-01-31", price: "50000" }], badLines: [] });
    expect(parsePriceCsv("instrument,date,price,currency\nCH0000000001,2025-01-31,1,EUR\nCH0000000001,2025-01-31,x,CHF", "2025-02-01").badLines).toEqual([2, 3]);
    expect(parsePriceCsv("a,b\n1,2", "2025-02-01").badLines).toEqual([1]);
  });

  test("staleness", () => {
    const now = new Date("2025-02-01T12:00:00Z");
    const k = { instrument: "crypto:BTC", source: "kraken", date: "2025-02-01" };
    expect(isStale({ ...k, fetchedAt: new Date("2025-02-01T11:30:00Z") }, now)).toBe(false);
    expect(isStale({ ...k, fetchedAt: new Date("2025-02-01T10:00:00Z") }, now)).toBe(true);
    expect(isStale({ instrument: "isin:CH0000000001", source: "statement", date: "2025-01-31" }, now)).toBe(false);
    expect(isStale({ instrument: "isin:CH0000000001", source: "manual", date: "2025-01-01" }, now)).toBe(true);
  });

  test("the crypto source is off unless switched on", () => {
    expect(cryptoSetting({})).toBe("off");
    expect(cryptoSetting({ FINANCE_PRICES_CRYPTO: "kraken" })).toBe("kraken");
    expect(() => cryptoSetting({ FINANCE_PRICES_CRYPTO: "yes" })).toThrow("refusing to start");
  });
});
