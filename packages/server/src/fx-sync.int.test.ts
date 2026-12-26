import { frankfurterSource, fxSettings, jobs, withCtx, type FxSource } from "@finance/core";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";

import { enqueueFxSyncIfDue, FX_JOB, syncFxRates } from "./fx-job";
import type { Env } from "./identity";
import { appOf, asOwner, integration, ownerMiddleware } from "./int-support";
import { jobRoutes } from "./routes/jobs";

// The rate sync (RFC 0012) against a fake Frankfurter in this process: no request leaves the machine.
// Its "ECB" publishes on weekdays only, at the rate 0.9 + day of month / 1000.

const day = (iso: string, plus: number) => new Date(Date.parse(iso) + plus * 86_400_000).toISOString().slice(0, 10);
const weekday = (iso: string) => ![0, 6].includes(new Date(iso).getUTCDay());
const rateOn = (iso: string) => Number((0.9 + Number(iso.slice(8)) / 1000).toFixed(3));

const asked: URLSearchParams[] = [];
let publishedUntil = "2025-12-31";
let answer: ((q: URLSearchParams) => Response) | undefined;
let server: ReturnType<typeof Bun.serve>;
let source: FxSource;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/v2/rates") return new Response("no", { status: 404 });
      const q = url.searchParams;
      asked.push(q);
      if (answer) return answer(q);
      const rows = [];
      for (let d = q.get("from")!; d <= q.get("to")! && d <= publishedUntil; d = day(d, 1)) if (weekday(d)) rows.push({ date: d, base: q.get("base"), quote: "CHF", rate: rateOn(d) });
      return Response.json(rows);
    },
  });
  source = frankfurterSource({ url: `http://127.0.0.1:${server.port}`, provider: "ECB" });
});
afterAll(() => server.stop(true));

test("settings: on with the public instance and ECB unless said otherwise; anything unclear stops the start", () => {
  expect(fxSettings({})).toEqual({ sync: true, url: "https://api.frankfurter.dev", provider: "ECB" });
  expect(fxSettings({ FX_SYNC: "off", FX_API_URL: "http://frankfurter:8080/", FX_PROVIDER: "SNB" })).toEqual({ sync: false, url: "http://frankfurter:8080", provider: "SNB" });
  expect(fxSettings({ FX_SYNC: "", FX_API_URL: "", FX_PROVIDER: "" })).toEqual(fxSettings({}));
  for (const env of [{ FX_SYNC: "no" }, { FX_API_URL: "frankfurter:8080" }, { FX_API_URL: "http://x/?a=1" }, { FX_PROVIDER: "ECB,SNB" }]) expect(() => fxSettings(env)).toThrow("FX_");
});

integration("exchange rate sync (migration 030, fx-job.ts)", (database) => {
  const sql = () => database().sql;
  const app = () => appOf(sql());
  beforeEach(async () => {
    await sql()`delete from jobs`;
    await sql()`delete from fx_history`;
    await sql()`delete from transactions`;
    await sql()`delete from statements`;
    asked.length = 0;
    publishedUntil = "2025-12-31";
    answer = undefined;
  });

  let n = 0;
  async function household(currency = "EUR") {
    const owner = `sync-${n++}`;
    const { householdId, userId } = await asOwner(sql(), owner);
    const [a] = await sql()`insert into accounts (household_id, kind, number, currency) values (${householdId}, 'account', ${"CH" + owner}, ${currency}) returning id`;
    const [f] = await sql()`insert into files (household_id, sha256, name, mime, size, kind) values (${householdId}, ${owner}, 'x.pdf', 'application/pdf', 1, 'rep') returning id`;
    const book = (date: string, privateTo: string | null = null) =>
      sql()`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, currency, text, dedupe_key) values (${householdId}, ${privateTo}, ${a!.id}, ${f!.id}, ${date}, -100, ${currency}, 'Kaffee', ${owner + date})`;
    return { owner, householdId, userId, account: a!.id as string, file: f!.id as string, book };
  }
  const stored = async (currency = "EUR") => (await sql()`select date::text as date, published_on::text as published_on, rate::float8 as rate, provider from fx_history where currency = ${currency} order by date`).map((r) => ({ ...r }));
  const now = (date: string) => new Date(`${date}T12:00:00Z`);

  test("without foreign money nothing is queued and nothing is asked", async () => {
    await (await household("CHF")).book("2025-03-03");
    expect(await enqueueFxSyncIfDue(app())).toBe(false);
    expect(await syncFxRates(app(), source, now("2025-03-10"))).toBe(0);
    expect(asked).toEqual([]);
  });

  test("every calendar day since the earliest booking of any household, private ones included, is stored once", async () => {
    const a = await household();
    const b = await household();
    await a.book("2025-03-10");
    await b.book("2025-03-08", b.userId); // a Saturday, private
    expect(await syncFxRates(app(), source, now("2025-03-11"))).toBe(4);
    expect(await stored()).toEqual([
      { date: "2025-03-08", published_on: "2025-03-07", rate: 0.907, provider: "ECB" },
      { date: "2025-03-09", published_on: "2025-03-07", rate: 0.907, provider: "ECB" },
      { date: "2025-03-10", published_on: "2025-03-10", rate: 0.91, provider: "ECB" },
      { date: "2025-03-11", published_on: "2025-03-11", rate: 0.911, provider: "ECB" },
    ]);
    // Only the currency, the range and the source leave the instance; the range starts 10 days early.
    expect(asked.map((q) => Object.fromEntries(q))).toEqual([{ providers: "ECB", base: "EUR", quotes: "CHF", from: "2025-02-26", to: "2025-03-11" }]);
    // Nothing is missing: nothing is asked.
    expect(await syncFxRates(app(), source, now("2025-03-11"))).toBe(0);
    expect(asked.length).toBe(1);
  });

  test("a day waits for a publication on or after it, and a stored one never changes", async () => {
    const a = await household();
    await a.book("2025-03-07"); // a Friday
    publishedUntil = "2025-03-07";
    expect(await syncFxRates(app(), source, now("2025-03-09"))).toBe(1); // Sunday: the weekend is open
    publishedUntil = "2025-03-10";
    expect(await syncFxRates(app(), { ...source, provider: "SNB" }, now("2025-03-11"))).toBe(3); // Tuesday before publication
    expect((await stored()).map((r) => [r.date, r.published_on, r.provider])).toEqual([
      ["2025-03-07", "2025-03-07", "ECB"],
      ["2025-03-08", "2025-03-07", "SNB"],
      ["2025-03-09", "2025-03-07", "SNB"],
      ["2025-03-10", "2025-03-10", "SNB"],
    ]);
  });

  test("an older import fetches only the gap, a year per request, and closes a weekend at its end", async () => {
    const a = await household();
    await a.book("2025-03-10");
    await syncFxRates(app(), source, now("2025-03-10"));
    asked.length = 0;
    await a.book("2023-03-10");
    await syncFxRates(app(), source, now("2025-03-10"));
    expect(asked.map((q) => [q.get("from"), q.get("to")])).toEqual([
      ["2023-02-28", "2024-03-18"],
      ["2024-02-28", "2025-03-10"],
      ["2025-02-27", "2025-03-10"], // the day left over
    ]);
    const rows = await stored();
    expect(rows.length).toBe((Date.parse("2025-03-10") - Date.parse("2023-03-10")) / 86_400_000 + 1);
    expect(rows.find((r) => r.date === "2025-03-09")!.published_on).toBe("2025-03-07");
  });

  test("statement dates count too", async () => {
    const a = await household("USD");
    await sql()`insert into statements (household_id, account_id, file_id, period_start, period_end, opening, closing, reconciled) values (${a.householdId}, ${a.account}, ${a.file}, '2025-03-03', '2025-03-31', 1, 1, true)`;
    await syncFxRates(app(), source, now("2025-03-04"));
    expect((await stored("USD")).map((r) => r.date)).toEqual(["2025-03-03", "2025-03-04"]);
  });

  test("the needs are told to the worker only, as currency and date", async () => {
    const a = await household();
    await a.book("2025-03-03");
    expect([...(await app()`select currency, since::text as since from fx_needs()`)].map((r) => ({ ...r }))).toEqual([{ currency: "EUR", since: "2025-03-03" }]);
    expect([...(await withCtx(app(), { householdId: a.householdId, userId: a.userId }, (tx) => tx`select * from fx_needs()`))]).toEqual([]);
  });

  test("a failed or nonsensical answer stores nothing of its currency; the other currencies still get theirs", async () => {
    await (await household("EUR")).book("2025-03-03");
    const row = { date: "2025-03-03", base: "EUR", quote: "CHF", rate: 0.9 };
    const bad: Response[] = [
      new Response("down", { status: 503 }),
      new Response("not json"),
      Response.json({ message: "no" }),
      Response.json([row, { ...row, date: "2025-03-04", rate: 0 }]),
      Response.json([{ ...row, rate: "0.9" }]),
      Response.json([{ ...row, quote: "USD" }]),
      Response.json([{ ...row, base: "GBP" }]),
      Response.json([{ ...row, date: "2030-01-01" }]),
      new Response("[" + " ".repeat(2 * 1024 * 1024) + "]"),
    ];
    for (const r of bad) {
      answer = () => r;
      await expect(syncFxRates(app(), source, now("2025-03-04"))).rejects.toThrow(/^exchange rates: /);
      expect(await stored()).toEqual([]);
    }
    await (await household("USD")).book("2025-03-03");
    answer = (q) => (q.get("base") === "EUR" ? new Response("down", { status: 500 }) : Response.json([{ ...row, base: "USD" }]));
    await expect(syncFxRates(app(), source, now("2025-03-04"))).rejects.toThrow("HTTP 500");
    expect((await stored("USD")).length).toBe(1);
    expect(await stored("EUR")).toEqual([]);
  });

  test("queued once a day, and again at once when something older arrives", async () => {
    const a = await household();
    await a.book("2025-03-03");
    expect(await enqueueFxSyncIfDue(app())).toBe(true);
    expect(await enqueueFxSyncIfDue(app())).toBe(false); // waiting
    const job = await jobs.claim(app(), "cpu");
    expect(job).toMatchObject({ kind: FX_JOB, householdId: null });
    await jobs.complete(app(), job!.id);
    expect(await enqueueFxSyncIfDue(app())).toBe(false); // done today
    await a.book("2025-03-04");
    expect(await enqueueFxSyncIfDue(app())).toBe(false); // newer: tomorrow's run has it
    await a.book("2024-12-31");
    expect(await enqueueFxSyncIfDue(app())).toBe(true); // older
    await sql()`update jobs set status = 'done', created_at = now() - interval '25 hours'`;
    expect(await enqueueFxSyncIfDue(app())).toBe(true);
  });

  test("a failing sync shows on the jobs screen of people with a foreign account, without its text", async () => {
    const eur = await household("EUR");
    const chf = await household("CHF");
    await eur.book("2025-03-03");
    await enqueueFxSyncIfDue(app());
    const job = await jobs.claim(app(), "cpu");
    await jobs.fail(app(), job!.id, "exchange rates: the source answered HTTP 503");
    const listed = async (owner: string) => {
      const web = new Hono<Env>();
      web.use("*", ownerMiddleware(sql()));
      web.route("/v1", jobRoutes());
      return ((await (await web.request("/v1/jobs", { headers: { "x-owner": owner } })).json()) as { jobs: { kind: string; status: string; problem: string }[] }).jobs.map((j) => [j.kind, j.status, j.problem]);
    };
    expect(await listed(eur.owner)).toEqual([[FX_JOB, "waiting", "rates_unavailable"]]);
    expect(await listed(chf.owner)).toEqual([]);
    await sql()`update jobs set status = 'failed'`;
    expect(await listed(eur.owner)).toEqual([[FX_JOB, "failed", "rates_unavailable"]]);
    // A later run has overtaken it, also once that run is done and no longer listed.
    await sql()`insert into jobs (kind, payload, requires, status) values (${FX_JOB}, '{}'::jsonb, 'cpu', 'done')`;
    expect(await listed(eur.owner)).toEqual([]);
  });
});
