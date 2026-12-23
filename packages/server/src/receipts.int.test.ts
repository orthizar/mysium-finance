import { Gate, ollama, type Extracted, type ParsedDoc } from "@finance/core";
import { afterAll, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, appOf, asOwner, hid, integration, ownerMiddleware, parseFile } from "./int-support";
import { providerInfo, runLlmJob } from "./llm";
import { readReceipt } from "./receipts";
import { fileRoutes } from "./routes/files";
import { householdRoutes } from "./routes/household";
import { money } from "./routes/money";
import { receiptRoutes } from "./routes/receipts";

// Issue #23. The provider is an in-process fake; MUSTER ANNA, Muster Markt, an example IBAN.

let read: unknown = {};
const sent: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname === "/api/show") return new Response("{}");
    sent.push(await req.text());
    return Response.json({ model: "v", done: true, done_reason: "stop", message: { content: JSON.stringify(read) } });
  },
});
afterAll(() => server.stop(true));

const env = { FINANCE_LLM_PROVIDER: "ollama", FINANCE_LLM_BASE_URL: `http://127.0.0.1:${server.port}`, FINANCE_LLM_MODEL: "m", FINANCE_LLM_VISION_MODEL: "v" };
const inference = ollama({ baseUrl: env.FINANCE_LLM_BASE_URL, model: "m", visionModel: "v" });

const IBAN = "CH9300762011623852957";
const extract = async (): Promise<Extracted> => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] }, ocr: false });
type T = [date: string, amount: number, text: string];
const doc = (txns: T[]) =>
  ({
    kind: "account",
    account: IBAN,
    reconciled: true,
    checks: [{ name: "totals", ok: true, expected: 0, actual: 0 }],
    opening: 100000,
    closing: 100000 + txns.reduce((n, t) => n + t[1], 0),
    periodStart: "2025-01-01",
    periodEnd: "2025-01-31",
    txns: txns.map(([date, amount, text]) => ({ date, amount, text, details: [], boxes: [] })),
  }) as unknown as ParsedDoc;

/** A PNG header naming a 10 x 10 image: all that is checked before it is sent. */
const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10, 8, 2, 0, 0, 0, n]);

const RECEIPT = { merchant: "Muster Markt", date: "2025-01-10", currency: "chf", total: 1000, items: [{ name: "Brot", amount: 333 }, { name: "Seife", amount: 667 }] };
const LINES = [{ name: "Brot", amount: 333, categoryId: "food.groceries" }, { name: "Seife", amount: 667, categoryId: null }];

integration("receipts (migration 024)", (database) => {
  const sql = () => database().sql;
  const app = () => {
    const hono = new Hono<Env>();
    hono.use("*", ownerMiddleware(sql()));
    for (const r of [money(), fileRoutes(), receiptRoutes(providerInfo(env)), householdRoutes(providerInfo(env))]) hono.route("/v1", r);
    return async (who: string, method: string, path: string, body?: unknown) => {
      const res = await hono.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any };
    };
  };
  let n = 0;
  const photo = async (owner: string) => {
    const id = await addFile(sql(), owner, `beleg${++n}.png`, "receipt", "image/png", png(n));
    await sql()`update files set uploaded_by = ${(await asOwner(sql(), owner)).userId} where id = ${id}`;
    return id;
  };
  const statement = async (owner: string, txns: T[]) => {
    const id = await addFile(sql(), owner, `konto-${owner}.pdf`, "rep", "application/pdf", owner);
    await parseFile(sql(), id, extract, () => doc(txns));
    return id;
  };
  const optIn = async (owner: string) => {
    expect((await app()(owner, "PUT", "/household/inference", { enabled: true })).status).toBe(200);
    expect((await app()(owner, "PUT", "/household/inference/me", { enabled: true })).status).toBe(200);
  };
  const work = () => runLlmJob(appOf(sql()), inference, new Gate((s) => inference.available(s), 0), { receipt: readReceipt });
  const scan = async (owner: string, answer: unknown = RECEIPT) => {
    const id = await photo(owner);
    read = answer;
    expect((await app()(owner, "POST", `/files/${id}/receipt/read`)).status).toBe(200);
    expect(await work()).toBe(true);
    return id;
  };
  const view = async (owner: string, id: string) => (await app()(owner, "GET", `/files/${id}/receipt`)).json;
  const apply = (owner: string, id: string, transactionId: string, items: unknown = LINES, total = 1000) => app()(owner, "PUT", `/files/${id}/receipt/split`, { transactionId, total, items });
  const spending = async (owner: string) =>
    Object.fromEntries((await app()(owner, "GET", "/spending?from=2025-01&to=2025-01")).json.rows.map((r: any) => [r.category, [Number(r.amount), r.n]]));
  const booking = async (owner: string, text: string) => (await sql()`select id from transactions where household_id = ${hid(sql(), owner)} and text = ${text}`)[0]!.id as string;
  const bookings = async (owner: string) => (await sql()`select count(*)::int as n from transactions where household_id = ${hid(sql(), owner)}`)[0]!.n as number;
  const whole = { "other.uncategorised": [-1000, 1] };
  const split = { "food.groceries": [-333, 1], "other.uncategorised": [-667, 1] };

  test("nothing is sent without consent; a read receipt waits and changes nothing", async () => {
    await statement("anna", [["2025-01-11", -1000, "Muster Markt"]]);
    const id = await photo("anna");
    expect(await app()("anna", "POST", `/files/${id}/receipt/read`)).toMatchObject({ status: 409, json: { code: "not_allowed" } });
    // The household's switch is not enough for an upload nothing has booked: its uploader decides too.
    await app()("anna", "PUT", "/household/inference", { enabled: true });
    expect(await app()("anna", "POST", `/files/${id}/receipt/read`)).toMatchObject({ status: 409, json: { code: "not_allowed" } });
    expect(sent.length).toBe(0);
    await optIn("anna");
    read = RECEIPT;
    await app()("anna", "POST", `/files/${id}/receipt/read`);
    await app()("anna", "POST", `/files/${id}/receipt/read`);
    expect((await sql()`select count(*)::int as n from jobs where kind = 'receipt'`)[0]!.n).toBe(1);
    expect(await work()).toBe(true);
    expect(sent.length).toBe(1);
    const v = await view("anna", id);
    expect(v).toMatchObject({ job: "done", receipt: { status: "review", transactionId: null, total: "1000", currency: "CHF", merchant: "Muster Markt" } });
    expect(v.candidates.map((c: any) => c.id)).toEqual([await booking("anna", "Muster Markt")]);
    expect(await bookings("anna")).toBe(1);
    expect(await spending("anna")).toEqual(whole);
  });

  test("sums must be exact; an applied split counts once, to the Rappen, and can be removed", async () => {
    await optIn("bruno");
    await statement("bruno", [["2025-01-11", -1000, "Muster Markt"], ["2025-01-12", -999, "Kiosk"], ["2025-01-13", 100, "TWINT MUSTER ANNA"]]);
    const id = await scan("bruno");
    const t = await booking("bruno", "Muster Markt");
    const before = await spending("bruno");
    expect(await apply("bruno", id, t, [LINES[0]])).toMatchObject({ status: 400, json: { code: "items_sum" } });
    expect(await apply("bruno", id, await booking("bruno", "Kiosk"))).toMatchObject({ status: 409, json: { code: "amount" } });
    expect(await apply("bruno", id, t, [{ ...LINES[0], categoryId: "transfer.internal" }, LINES[1]])).toMatchObject({ status: 400 });
    expect(await spending("bruno")).toEqual(before);
    expect((await apply("bruno", id, t)).status).toBe(200);
    expect(await spending("bruno")).toMatchObject({ "food.groceries": [-333, 1], "other.uncategorised": [-667 - 999 + 100, 3] });
    expect((await app()("bruno", "GET", "/summary/monthly")).json.months[0].spending).toBe("1899");
    expect((await app()("bruno", "GET", `/transactions/${t}`)).json.receipt).toMatchObject({ fileId: id, items: LINES });

    // A second receipt cannot take the same booking.
    const other = await scan("bruno");
    expect((await view("bruno", other)).candidates).toEqual([]);
    expect(await apply("bruno", other, t)).toMatchObject({ status: 409, json: { code: "taken" } });
    // An applied receipt is not read again.
    expect(await app()("bruno", "POST", `/files/${id}/receipt/read`)).toMatchObject({ status: 409, json: { code: "applied" } });

    // A payback is shared over the lines without losing a Rappen.
    await app()("bruno", "POST", `/transactions/${t}/reimbursements`, { incomeId: await booking("bruno", "TWINT MUSTER ANNA") });
    const paid = await spending("bruno");
    expect(paid["food.groceries"][0] + paid["other.uncategorised"][0]).toBe(-900 - 999);

    expect((await app()("bruno", "DELETE", `/files/${id}/receipt/split`)).status).toBe(200);
    expect(await spending("bruno")).toEqual({ "other.uncategorised": [-1899, 2] });
  });

  test("the split survives a re-parse, is unlinked with its statement and goes with its photo", async () => {
    await optIn("carla");
    const konto = await statement("carla", [["2025-01-11", -1000, "Muster Markt"]]);
    const id = await scan("carla");
    const first = await booking("carla", "Muster Markt");
    await apply("carla", id, first);
    await parseFile(sql(), konto, extract, () => doc([["2025-01-11", -1000, "Muster Markt Bern"]]));
    const second = await booking("carla", "Muster Markt Bern");
    expect(second).not.toBe(first);
    expect((await view("carla", id)).receipt).toMatchObject({ status: "applied", transactionId: second });
    expect(await spending("carla")).toEqual(split);
    expect((await sql()`select count(*)::int as n from reparse_carry`)[0]!.n).toBe(0);

    await sql()`delete from files where id = ${konto}`;
    expect((await view("carla", id)).receipt).toMatchObject({ status: "applied", transactionId: null, items: LINES });
    expect(await spending("carla")).toEqual({});

    const again = await statement("carla", [["2025-01-11", -1000, "Muster Markt"]]);
    await app()("carla", "DELETE", `/files/${id}/receipt/split`);
    await apply("carla", id, await booking("carla", "Muster Markt"));
    await sql()`delete from files where id = ${id}`;
    expect(await spending("carla")).toEqual(whole);
    expect((await sql()`select count(*)::int as n from receipts where file_id = ${id}`)[0]!.n).toBe(0);
    expect(again).toBeTruthy();
  });

  test("household scoping and private bookings", async () => {
    await optIn("dora");
    await asOwner(sql(), "emil");
    expect((await app()("dora", "POST", "/household/members", { username: "emil" })).status).toBe(201);
    await statement("dora", [["2025-01-11", -1000, "Muster Markt"]]);
    const dora = (await asOwner(sql(), "dora")).userId;
    await sql()`update transactions set private_to = ${dora} where household_id = ${hid(sql(), "dora")}`;
    await sql()`update accounts set private_to = ${dora} where household_id = ${hid(sql(), "dora")}`;
    const id = await scan("dora");
    const t = await booking("dora", "Muster Markt");

    // Another household sees nothing of it.
    await asOwner(sql(), "fritz");
    expect((await app()("fritz", "GET", `/files/${id}/receipt`)).status).toBe(404);
    expect((await apply("fritz", id, t)).status).toBe(404);
    // A housemate sees the shared photo but not the private booking.
    expect((await view("emil", id)).candidates).toEqual([]);
    expect((await apply("emil", id, t)).status).toBe(404);

    expect((await apply("dora", id, t)).status).toBe(200);
    expect(await spending("dora")).toEqual(split);
    expect((await app()("emil", "GET", `/files/${id}/receipt`)).status).toBe(404);
    expect(await spending("emil")).toEqual({});

    // A split whose privacy no longer matches its booking does not count.
    await sql()`update transactions set private_to = null where id = ${t}`;
    expect(await spending("dora")).toEqual(whole);
  });
});
