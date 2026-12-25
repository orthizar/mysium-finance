/**
 * Health insurer statements and salary certificates are private to their uploader by default, with a
 * switch to share them and back (migration 027). Two members of one household; synthetic data only.
 */
import { withCtx, type Extracted, type PdfText, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Env } from "./identity";
import { addFile, appOf, asOwner, ingest, integration, ownerMiddleware, parseFile } from "./int-support";
import { fileRoutes } from "./routes/files";
import { jobRoutes } from "./routes/jobs";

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

  test("a queued document kept as a document before it was read is released unless its name says what it is", async () => {
    const { sql } = db();
    const call = api(sql);
    const { a, anna } = await pair(sql);
    const [plain, salary] = [await upload(sql, anna), await upload(sql, anna, "Lohnausweis.pdf")];
    for (const id of [plain, salary]) expect((await call(a, "POST", `/files/${id}/archive`)).status).toBe(200);
    expect((await row(sql, plain)).private_to).toBeNull();
    expect((await row(sql, salary)).private_to).toBe(anna.userId);
  });
});
