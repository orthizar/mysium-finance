/**
 * Health insurer statements and salary certificates are private to their uploader by default, with a
 * switch to share them and back (migration 027). Two members of one household; synthetic data only.
 */
import { withCtx, type Extracted, type ParsedDoc, type PdfText, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, appOf, asOwner, ingest, integration, ownerMiddleware, parseFile } from "./int-support";
import { fileRoutes } from "./routes/files";
import { jobRoutes } from "./routes/jobs";
import { receiptRoutes } from "./routes/receipts";

const fixture = (path: string): PdfText => {
  const f = JSON.parse(readFileSync(new URL(`../../core/src/parsers/${path}.words.json`, import.meta.url), "utf8"));
  return { pages: f.pages, words: f.words };
};
const HEALTH = fixture("visana/leistungsabrechnung/fixtures/garant");
const OTHER: PdfText = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Quittung", x0: 60, y0: 90, x1: 110, y1: 100 }] };
/** A salary certificate, as the parser's own tests draw one. */
const SALARY: PdfText = {
  pages: [{ width: 595, height: 842 }],
  words: ([[30, "Lohnausweis", undefined], [50, "01.01.2025 bis 31.12.2025", undefined], [302, "1. Lohn", "1'000.00"], [471, "8. Bruttolohn", "1'000.00"], [533, "11. Nettolohn", "1'000.00"]] as const).flatMap(([y1, label, amount]) => [
    ...label.split(" ").map((text, i) => ({ page: 1, text, x0: 66 + i * 70, x1: 126 + i * 70, y0: y1 - 8, y1 })),
    ...(amount ? [{ page: 1, text: amount, x0: 510, x1: 560, y0: y1 - 8, y1 }] : []),
  ]),
};
const extract = (pdf: PdfText) => async (): Promise<Extracted> => ({ pdf, ocr: false });

let n = 0;
/** An admin and a member of one fresh household. */
async function pair(sql: Sql) {
  const [a, b] = [`anna-${++n}`, `ben-${n}`];
  const anna = await asOwner(sql, a);
  const ben = await asOwner(sql, b);
  await sql`delete from memberships where user_id = ${ben.userId}`;
  await sql`insert into memberships (household_id, user_id, role) values (${anna.householdId}, ${ben.userId}, 'member')`;
  return { a, b, anna, ben: { userId: ben.userId, householdId: anna.householdId } };
}

function api(sql: Sql) {
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(sql));
  app.route("/v1", fileRoutes());
  app.route("/v1", receiptRoutes(null));
  app.route("/v1", jobRoutes({ name: "p", destination: "d", model: "m", visionModel: null }));
  return async (who: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
}

const upload = async (sql: Sql, who: { householdId: string; userId: string }, name = "scan.pdf") => (await ingest(sql, who, name, new TextEncoder().encode(`%PDF-1.4 synthetic ${++n}`)))[0]!.id!;
const row = async (sql: Sql, id: string) => (await sql`select private_to, sharing from files where id = ${id}`)[0]!;
/** What the other member gets to see of a file, through every door. */
async function seen(sql: Sql, call: ReturnType<typeof api>, who: string, ctx: { householdId: string; userId: string }, id: string) {
  const list = (await call(who, "GET", "/files")).json.files.some((f: any) => f.id === id);
  const detail = (await call(who, "GET", `/files/${id}`)).status;
  const jobs = (await call(who, "GET", "/jobs")).json.jobs.some((j: any) => j.document?.id === id);
  // Row-level security on its own, whatever a route forgets to filter.
  const rows = await withCtx(appOf(sql), ctx, async (tx) => ({
    files: (await tx`select 1 from files where id = ${id}`).length,
    parses: (await tx`select 1 from parses where file_id = ${id}`).length,
  }));
  return { list, detail, jobs, ...rows };
}
const HIDDEN = { list: false, detail: 404, jobs: false, files: 0, parses: 0 };

integration("health statements and salary certificates are private to the uploader", (db) => {
  for (const [what, pdf, name] of [["a health insurer statement", HEALTH, "scan.pdf"], ["a salary certificate", SALARY, "Lohnausweis_2025.pdf"]] as const) {
    test(`${what} is private from the upload on, and the uploader can share it and take it back`, async () => {
      const { sql } = db();
      const call = api(sql);
      const { a, b, anna, ben } = await pair(sql);
      const id = await upload(sql, anna, name);
      // Before it is read, nobody knows what it is: the other member does not see it.
      expect(await seen(sql, call, b, ben, id)).toEqual(HIDDEN);
      await parseFile(sql, id, extract(pdf));
      expect({ ...(await row(sql, id)) }).toEqual({ private_to: anna.userId, sharing: "auto" });
      expect(await seen(sql, call, b, ben, id)).toEqual(HIDDEN);
      expect((await call(a, "GET", `/files/${id}`)).json).toMatchObject({ file: { private: true }, parse: { summary: { kind: "evidence" } }, privacy: "make-shared" });
      // Only the uploader decides.
      expect((await call(b, "PATCH", `/files/${id}/privacy`, { private: false })).status).toBe(404);

      expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: false })).status).toBe(200);
      expect(await seen(sql, call, b, ben, id)).toMatchObject({ list: true, detail: 200, files: 1, parses: 1 });
      expect((await call(b, "PATCH", `/files/${id}/privacy`, { private: true })).status).toBe(403);
      // A later reading does not undo the choice.
      await parseFile(sql, id, extract(pdf));
      expect((await row(sql, id)).private_to).toBeNull();

      expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: true })).status).toBe(200);
      expect(await seen(sql, call, b, ben, id)).toEqual(HIDDEN);
      await parseFile(sql, id, extract(pdf));
      expect((await row(sql, id)).private_to).toBe(anna.userId);
    });
  }

  test("any other document is shared once it has been read, with no switch", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, b, anna, ben } = await pair(sql);
    const id = await upload(sql, anna);
    await parseFile(sql, id, extract(OTHER));
    expect({ ...(await row(sql, id)) }).toEqual({ private_to: null, sharing: "auto" });
    expect(await seen(sql, call, b, ben, id)).toMatchObject({ list: true, detail: 200, parses: 1 });
    expect((await call(a, "GET", `/files/${id}`)).json.privacy).toBeNull();
    expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: true })).status).toBe(409);
    // Read as a health statement later (a parser upgrade, a better scan), it becomes private.
    await parseFile(sql, id, extract(HEALTH));
    expect((await row(sql, id)).private_to).toBe(anna.userId);
  });

  // A Pillar 3a certificate is a tax document, not a health or salary one; year-end statements are bank ones.
  for (const path of ["ch/pillar3a/fixtures/certificate", "clientis/kontoauszug/fixtures/closing", "valiant/kontoauszug/fixtures/closing", "raiffeisen/kontoauszug/fixtures/turnover"]) {
    test(`${path.split("/fixtures")[0]} is shared once read, as is what it created`, async () => {
      const { sql } = db();
      const call = api(sql);
      const { a, b, anna, ben } = await pair(sql);
      const id = await upload(sql, anna);
      await parseFile(sql, id, extract(fixture(path)));
      expect({ ...(await row(sql, id)) }).toEqual({ private_to: null, sharing: "auto" });
      expect(await seen(sql, call, b, ben, id)).toMatchObject({ list: true, detail: 200, parses: 1 });
      expect((await sql`select status from parses where file_id = ${id} and current`)[0]!.status).toBe("ok");
      expect((await sql`select 1 from accounts where household_id = ${anna.householdId} and private_to is not null`).length).toBe(0);
      expect((await call(a, "GET", `/files/${id}`)).json.privacy).toBeNull();
    });
  }

  test("a document uploaded before this stays as it was", async () => {
    const { sql } = db();
    const { a, anna } = await pair(sql);
    const id = await addFile(sql, a, "old.pdf", "unknown", "application/pdf", `old ${++n}`);
    await sql`update files set uploaded_by = ${anna.userId} where id = ${id}`;
    await parseFile(sql, id, extract(HEALTH));
    expect({ ...(await row(sql, id)) }).toEqual({ private_to: null, sharing: null });
  });

  test("a model is asked only with the uploader's own opt-in, and deleting it stays the uploader's", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, b, anna, ben } = await pair(sql);
    const id = await upload(sql, anna);
    await parseFile(sql, id, extract(HEALTH));
    await sql`update households set llm_enabled = true where id = ${anna.householdId}`;
    await sql`update memberships set llm_enabled = true where user_id = ${ben.userId}`;
    expect((await sql`select llm_file_allowed(${anna.householdId}, ${id}) as ok`)[0]!.ok).toBe(false);
    expect((await call(b, "DELETE", `/files/${id}`)).status).toBe(404);
    expect((await call(a, "DELETE", `/files/${id}`)).status).toBe(200);
    expect((await sql`select count(*)::int as n from parses where file_id = ${id}`)[0]!.n).toBe(0);
  });

  test("a document kept as a document before it was ever read stays private, with the switch to share it", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, b, anna, ben } = await pair(sql);
    const id = await upload(sql, anna);
    expect((await call(a, "POST", `/files/${id}/archive`)).status).toBe(200);
    expect((await row(sql, id)).private_to).toBe(anna.userId);
    expect(await seen(sql, call, b, ben, id)).toEqual(HIDDEN);
    expect((await call(a, "GET", `/files/${id}`)).json.privacy).toBe("make-shared");
    expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: false })).status).toBe(200);
    expect(await seen(sql, call, b, ben, id)).toMatchObject({ list: true, detail: 200 });
  });

  const nothing: PdfText = { pages: [{ width: 595, height: 842 }], words: [] };
  const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(`synthetic ${++n}`)]);
  const encrypted = async (): Promise<Extracted> => {
    throw Object.assign(new Error("needs a password"), { name: "PasswordException" });
  };
  const UNREAD: [string, "photo" | "pdf", () => Promise<Extracted>][] = [
    ["a photo with OCR off", "photo", async () => ({ pdf: { pages: [], words: [] }, ocr: false, unread: true, note: "image; OCR engine not available" })],
    ["a photo in which OCR finds no word", "photo", async () => ({ pdf: nothing, ocr: true })],
    ["a scan whose OCR failed, with a few characters of text", "pdf", async () => ({ pdf: OTHER, ocr: false, unread: true, note: "OCR failed: timed out" })],
    ["a scan over the OCR page limit", "pdf", async () => ({ pdf: { pages: nothing.pages, words: [] }, ocr: false, unread: true, note: "scanned PDF has 99 pages" })],
    ["a document over the page limit of the parsers", "pdf", async () => ({ pdf: { pages: Array(201).fill(nothing.pages[0]), words: OTHER.words }, ocr: false })],
    ["an encrypted PDF", "pdf", encrypted],
  ];
  for (const [what, type, reading] of UNREAD) {
    test(`${what} could not be read: it stays private, with the switch to share it`, async () => {
      const { sql } = db();
      const call = api(sql);
      const { a, b, anna, ben } = await pair(sql);
      const id = type === "photo" ? (await ingest(sql, anna, "foto.png", png()))[0]!.id! : await upload(sql, anna, "scan.pdf");
      await parseFile(sql, id, reading);
      expect((await row(sql, id)).private_to).toBe(anna.userId);
      expect(await seen(sql, call, b, ben, id)).toEqual(HIDDEN);
      expect((await call(a, "GET", `/files/${id}`)).json.privacy).toBe("make-shared");
      // Read after all (OCR installed, a better engine), and it is nothing personal: shared as usual.
      await parseFile(sql, id, extract(OTHER));
      expect((await row(sql, id)).private_to).toBeNull();
    });
  }

  test("an unread upload the uploader shared stays shared", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, anna } = await pair(sql);
    const id = await upload(sql, anna);
    await parseFile(sql, id, encrypted);
    expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: false })).status).toBe(200);
    await parseFile(sql, id, encrypted);
    expect((await row(sql, id)).private_to).toBeNull();
  });

  test("a receipt photo later read as a health statement: the receipt follows the file and its split is taken back", async () => {
    const { sql } = db();
    const { anna } = await pair(sql);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(`synthetic ${++n}`)]);
    const id = (await ingest(sql, anna, "foto.png", png))[0]!.id!;
    await parseFile(sql, id, extract(OTHER));
    const h = anna.householdId;
    const [acct] = await sql`insert into accounts (household_id, kind, number) values (${h}, 'account', ${"CH-R" + n}) returning id`;
    const [t] = await sql`insert into transactions (household_id, account_id, booking_date, amount, text, dedupe_key) values (${h}, ${acct!.id}, '2025-01-05', -100, 'Pizzeria Roma', ${"r" + n}) returning id`;
    await sql`insert into receipts (household_id, file_id, transaction_id, account_id, status, total, items, provider, model, prompt_version)
      values (${h}, ${id}, ${t!.id}, ${acct!.id}, 'applied', 100, ${sql.json([{ name: "x", amount: 100, categoryId: null }])}, 'p', 'm', 'v')`;
    const parts = async () => (await sql`select count(*)::int as n from receipt_parts where transaction_id = ${t!.id}`)[0]!.n;
    expect(await parts()).toBe(1);
    await parseFile(sql, id, extract(HEALTH));
    expect({ ...(await sql`select private_to, status, transaction_id, account_id from receipts where file_id = ${id}`)[0]! }).toEqual({ private_to: anna.userId, status: "review", transaction_id: null, account_id: null });
    expect(await parts()).toBe(0);
  });

  test("a receipt that followed a private account's booking stays private for that reason: no switch", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, anna } = await pair(sql);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(`synthetic ${++n}`)]);
    const id = (await ingest(sql, anna, "foto.png", png))[0]!.id!;
    await parseFile(sql, id, extract(OTHER));
    const h = anna.householdId;
    const [acct] = await sql`insert into accounts (household_id, kind, number, private_to) values (${h}, 'account', ${"CH-F" + n}, ${anna.userId}) returning id`;
    const [t] = await sql`insert into transactions (household_id, private_to, account_id, booking_date, amount, text, dedupe_key) values (${h}, ${anna.userId}, ${acct!.id}, '2025-01-05', -100, 'Pizzeria Roma', ${"f" + n}) returning id`;
    await sql`insert into receipts (household_id, file_id, status, total, items, provider, model, prompt_version) values (${h}, ${id}, 'review', 100, '[]', 'p', 'm', 'v')`;
    expect((await call(a, "PUT", `/files/${id}/receipt/split`, { transactionId: t!.id, total: 100, items: [{ name: "x", amount: 100, categoryId: null }] })).status).toBe(200);
    expect((await call(a, "DELETE", `/files/${id}/receipt/split`)).status).toBe(200);
    expect((await row(sql, id)).private_to).toBe(anna.userId);
    expect((await call(a, "GET", `/files/${id}`)).json.privacy).toBeNull();
  });

  /** A reading of an account statement, standing in for a bank parser. */
  const statement = (account: string) => () =>
    ({ kind: "account", account, periodStart: "2025-01-01", periodEnd: "2025-01-31", opening: 0, closing: 0, txns: [], checks: [{ name: "balances", expected: 0, actual: 0, unit: "money", ok: true, kind: "total" }], reconciled: true }) as ParsedDoc;
  const privateAccount = async (sql: Sql, who: { householdId: string; userId: string }) => {
    const number = `CH00PRIVATE${++n}`;
    await sql`insert into accounts (household_id, kind, number, private_to) values (${who.householdId}, 'account', ${number}, ${who.userId})`;
    return number;
  };

  test("a scan of a private account is private because of the account: no switch here", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, anna } = await pair(sql);
    const id = await upload(sql, anna);
    await parseFile(sql, id, async () => ({ pdf: OTHER, ocr: true }), statement(await privateAccount(sql, anna)));
    expect((await row(sql, id)).private_to).toBe(anna.userId);
    expect((await call(a, "GET", `/files/${id}`)).json.privacy).toBeNull();
    expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: false })).status).toBe(409);
  });

  for (const ocr of [true, false]) {
    test(`a re-reading (${ocr ? "scan" : "text"}) does not override the choice to share`, async () => {
      const { sql } = db();
      const call = api(sql);
      const { a, anna } = await pair(sql);
      const id = await upload(sql, anna);
      expect((await call(a, "PATCH", `/files/${id}/privacy`, { private: false })).status).toBe(200);
      await parseFile(sql, id, async () => ({ pdf: OTHER, ocr }), statement(await privateAccount(sql, anna)));
      expect({ ...(await row(sql, id)) }).toEqual({ private_to: null, sharing: "chosen" });
    });
  }

  test("picking a bank parser for a file held private only in doubt releases it before the account is created", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, anna } = await pair(sql);
    const id = await upload(sql, anna, "Lohnausweis_oder_nicht.pdf");
    await parseFile(sql, id, extract(OTHER));
    expect((await row(sql, id)).private_to).toBe(anna.userId);
    expect((await call(a, "POST", `/files/${id}/classify`, { parser: "postfinance.rep" })).status).toBe(200);
    const account = `CH00DOUBT${++n}`;
    await parseFile(sql, id, extract(OTHER), statement(account));
    expect((await row(sql, id)).private_to).toBeNull();
    expect((await sql`select private_to from accounts where number = ${account}`)[0]!.private_to).toBeNull();
  });

  test("picking a bank parser does not release a file that reads as a health statement", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, anna } = await pair(sql);
    const id = await upload(sql, anna);
    const broken = fixture("visana/leistungsabrechnung/fixtures/wrong-net.broken");
    await parseFile(sql, id, extract(broken));
    expect((await call(a, "POST", `/files/${id}/classify`, { parser: "postfinance.rep" })).status).toBe(200);
    await parseFile(sql, id, extract(broken), statement(`CH00SURE${++n}`));
    expect((await row(sql, id)).private_to).toBe(anna.userId);
  });
});
