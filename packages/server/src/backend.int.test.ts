import { expect, test } from "bun:test";
import type { CsvMapping, Sql } from "@finance/core";
import { blobs } from "./store";
import { zipSync } from "fflate";
import { Hono } from "hono";

import type { Env } from "./identity";
import { asOwner, hid, integration, ingest, sqlDeps, appOf } from "./int-support";
import { inRequest } from "./request";
import { csvRoutes } from "./routes/csv";
import { fileRoutes } from "./routes/files";
import { hashToken, ingestRoute, tokenRoutes } from "./routes/tokens";

// Characterisation of the backend's own SQL: files, ingest, transactions, summary, tokens, CSV mappings.
// Synthetic data only.

type Call = (owner: string, method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; res: Response }>;
function appFor(sql: Sql): Call {
  const app = new Hono<Env>();
  app.use("*", async (c, next) => {
    const r = await asOwner(sql, c.req.header("x-owner") ?? "");
    c.set("userId", r.userId);
    c.set("householdId", r.householdId);
    await inRequest(appOf(sql), c, next);
  });
  app.route("/v1", fileRoutes());
  app.route("/v1", tokenRoutes());
  app.route("/v1", csvRoutes());
  return async (owner, method, path, body) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": owner, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (res.headers.get("content-type") ?? "").includes("json") ? await res.clone().json() : undefined;
    return { status: res.status, json, res };
  };
}

const upload = async (sql: Sql, owner: string, ...files: [string, Uint8Array | string][]) => {
  const app = new Hono<Env>();
  const r = await asOwner(sql, owner);
  app.use("*", async (c, next) => (c.set("userId", r.userId), c.set("householdId", r.householdId), inRequest(appOf(sql), c, next)));
  app.route("/v1", fileRoutes());
  const form = new FormData();
  for (const [n, b] of files) form.append("file", new File([(typeof b === "string" ? new TextEncoder().encode(b) : b) as BlobPart], n));
  const res = await app.request("/v1/files", { method: "POST", body: form });
  if (!(res.headers.get("content-type") ?? "").includes("json")) throw new Error(`${res.status} ${await res.clone().text()}`);
  return { status: res.status, json: (await res.json()) as any };
};

const mapping: CsvMapping = {
  name: "Example Bank",
  account: "CH00 0000 0000 0000 0000 0",
  accountAnchor: { line: 0, column: 2 },
  delimiter: ";",
  skipLines: 2,
  openingBalance: { line: 0, column: 1 },
  closingBalance: { line: 1, column: 1 },
  columns: { date: "Date", text: ["Text"], amount: "Amount", balance: "Balance" },
  dateFormat: "DD.MM.YYYY",
  number: { thousands: "'", decimal: "." },
  sign: "signed",
  order: "oldest-first",
};
const csv = [`Opening;1'000.00;${mapping.account}`, "Closing;955.50", "Date;Text;Amount;Balance", "02.03.2025;Pizzeria Roma;-44.50;955.50"].join("\n");

const jobCount = async (sql: Sql, fileId: string) => (await sql`select count(*)::int as n from jobs where payload->>'fileId' = ${fileId}`)[0]!.n as number;

integration("backend: files, ingest, transactions, summary", (db) => {
  test("upload stores a file, queues a parse, and reports duplicates, skips and ZIP members", async () => {
    const { sql } = db();
    const owner = "up-a";
    const r1 = await upload(sql, owner, ["a.pdf", "up-a pdf bytes"]);
    expect(r1.status).toBe(200);
    expect(r1.json.results).toHaveLength(1);
    const id = r1.json.results[0].id as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys(r1.json.results[0]).sort()).toEqual(["id", "name"]);
    const [f] = await sql`select household_id, name, mime, size from files where id = ${id}`;
    expect({ ...f }).toEqual({ household_id: (await asOwner(sql, owner)).householdId, name: "a.pdf", mime: "application/pdf", size: 14 });
    const jobs = await sql`select kind, requires, status, payload from jobs where payload->>'fileId' = ${id}`;
    expect(jobs.map((j) => ({ ...j }))).toEqual([{ kind: "parse", requires: "cpu", status: "queued", payload: { fileId: id } }]);

    // Same bytes under another name: duplicate, no new row, no new job.
    const r2 = await upload(sql, owner, ["renamed.pdf", "up-a pdf bytes"]);
    expect(r2.json.results).toEqual([{ name: "renamed.pdf", duplicate: true }]);
    expect((await sql`select count(*)::int as n from files where household_id = ${hid(sql, owner)}`)[0]!.n).toBe(1);
    expect(await jobCount(sql, id)).toBe(1);

    // Another owner may hold the same bytes.
    expect((await upload(sql, "up-b", ["a.pdf", "up-a pdf bytes"])).json.results[0].id).toBeTruthy();

    // Skipped and ZIP members, kind and mime by extension.
    const zip = zipSync({ "x/one.png": new Uint8Array([1, 2, 3, 4]), "two.txt": new Uint8Array([5]), "three.webp": new Uint8Array([9, 9]) });
    const r4 = await upload(sql, owner, ["bundle.zip", zip], ["note.txt", "hello"], ["bad.xml", "<a/>"]);
    expect(r4.json.results.map((x: any) => [x.name, !!x.id, x.skipped ?? null])).toEqual([
      ["one.png", true, null],
      ["three.webp", true, null],
      ["note.txt", false, "not a PDF, camt.053 XML, CSV, image or ZIP"],
      ["bad.xml", false, "XML, but not camt.053"],
    ]);
    const rows = await sql`select name, mime, kind from files where household_id = ${hid(sql, owner)} and name in ('one.png', 'three.webp') order by name`;
    expect(rows.map((x) => ({ ...x }))).toEqual([
      { name: "one.png", mime: "image/png", kind: "receipt" },
      { name: "three.webp", mime: "image/webp", kind: "receipt" },
    ]);
    expect((await upload(sql, owner)).status).toBe(400);
  });

  test("a CSV is stored only when a mapping reconciles it", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const owner = "up-csv";
    const refused = await upload(sql, owner, ["x.csv", csv]);
    expect(refused.json.results[0].skipped).toMatch(/no CSV mapping is registered/);
    expect((await call(owner, "PUT", "/csv-mappings", mapping)).status).toBe(200);
    const ok = await upload(sql, owner, ["x.csv", csv]);
    expect(ok.json.results[0].id).toBeTruthy();
    const [f] = await sql`select mime, kind from files where id = ${ok.json.results[0].id}`;
    expect({ ...f }).toEqual({ mime: "text/csv", kind: "csv" });
    expect((await upload(sql, owner, ["y.csv", csv])).json.results).toEqual([{ name: "y.csv", duplicate: true }]);
  });

  test("status counts jobs by requires and status", async () => {
    const { sql } = db();
    const call = appFor(sql);
    await upload(sql, "status-a", ["s1.pdf", "status one"], ["s2.pdf", "status two"]);
    const res = await call("status-a", "GET", "/status");
    expect(res.status).toBe(200);
    const queued = res.json.jobs.find((j: any) => j.requires === "cpu" && j.status === "queued");
    expect(Object.keys(queued).sort()).toEqual(["n", "requires", "status"]);
    expect(typeof queued.n).toBe("number");
    expect(queued.n).toBeGreaterThanOrEqual(2);
  });

  test("file list, detail, raw and reparse, scoped to the owner", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const owner = "files-a";
    const up = await upload(sql, owner, ["old.pdf", "files-a old"], ["new.pdf", "files-a new"]);
    const [oldId, newId] = up.json.results.map((r: any) => r.id as string) as [string, string];
    await sql`update files set uploaded_at = '2025-01-10T10:00:00Z' where id = ${oldId}`;
    await sql`update files set uploaded_at = '2025-02-10T10:00:00Z' where id = ${newId}`;
    await sql`insert into parses (file_id, household_id, parser, parser_version, status, summary) values (${oldId}, ${hid(sql, owner)}, 'p', '1', 'ok', ${sql.json({ periodEnd: "2025-06-30" })})`;
    await sql`insert into parses (file_id, household_id, parser, parser_version, status, current) values (${oldId}, ${hid(sql, owner)}, 'p', '0', 'failed', false)`;
    await upload(sql, "files-b", ["other.pdf", "files-b other"]);

    const list = await call(owner, "GET", "/files");
    expect(list.status).toBe(200);
    expect(list.json.files.map((f: any) => f.name)).toEqual(["old.pdf", "new.pdf"]); // by period end, then upload date
    expect(Object.keys(list.json.files[0]).sort()).toEqual(["checks", "error", "id", "job", "kind", "name", "private", "size", "status", "summary", "uploaded_at"]);
    expect(list.json.files[0]).toMatchObject({ id: oldId, status: "ok", summary: { periodEnd: "2025-06-30" }, checks: [], error: null, job: "queued", size: 11, uploaded_at: "2025-01-10T10:00:00.000Z" });
    expect(list.json.files[1]).toMatchObject({ id: newId, status: null, summary: null, checks: null, job: "queued" });

    const detail = await call(owner, "GET", `/files/${oldId}`);
    expect(detail.status).toBe(200);
    expect(Object.keys(detail.json).sort()).toEqual(["file", "parse", "parserVersion", "transactions"]);
    expect(detail.json.file).toEqual({ id: oldId, name: "old.pdf", kind: detail.json.file.kind, mime: "application/pdf", size: 11, uploaded_at: "2025-01-10T10:00:00.000Z", private: false });
    expect(Object.keys(detail.json.parse).sort()).toEqual(["checks", "created_at", "error", "pages", "parser", "parser_version", "status", "summary"]);
    expect(detail.json.parse).toMatchObject({ status: "ok", parser: "p", parser_version: "1", pages: [], checks: [], error: null });
    expect(typeof detail.json.parserVersion).toBe("string");
    expect(detail.json.transactions).toEqual([]);
    expect((await call(owner, "GET", `/files/${newId}`)).json.parse).toBeNull();
    const foreign = await call("files-b", "GET", `/files/${oldId}`);
    expect({ status: foreign.status, json: foreign.json }).toEqual({ status: 404, json: { error: "not found" } });
    expect((await call(owner, "GET", "/files/00000000-0000-0000-0000-000000000000")).status).toBe(404);

    const raw = await call(owner, "GET", `/files/${oldId}/raw`);
    expect(raw.status).toBe(200);
    expect(await raw.res.text()).toBe("files-a old");
    expect(raw.res.headers.get("content-type")).toBe("application/pdf");
    expect((await call("files-b", "GET", `/files/${oldId}/raw`)).status).toBe(404);
    // A row whose original is gone from the store: 404, without the immutable cache header.
    const [{ sha256 }] = (await sql`select sha256 from files where id = ${oldId}`) as unknown as [{ sha256: string }];
    const bytes = await blobs().get({ sha256 });
    await blobs().delete({ sha256 });
    const gone = await call(owner, "GET", `/files/${oldId}/raw`);
    expect(gone.status).toBe(404);
    expect(gone.res.headers.get("cache-control")).toBeNull();
    await blobs().put(bytes);

    const before = await jobCount(sql, oldId);
    const re = await call(owner, "POST", `/files/${oldId}/reparse`);
    expect({ status: re.status, json: re.json }).toEqual({ status: 200, json: { queued: true } });
    expect(await jobCount(sql, oldId)).toBe(before + 1);
    expect((await call("files-b", "POST", `/files/${oldId}/reparse`)).status).toBe(404);
    expect(await jobCount(sql, oldId)).toBe(before + 1);
  });

  const seedTxns = async (sql: Sql, owner: string) => {
    const fileId = (await upload(sql, owner, ["s.pdf", `${owner} s`])).json.results[0].id as string;
    const [acc] = await sql`insert into accounts (household_id, kind, number, name) values (${hid(sql, owner)}, 'account', ${owner + "-acc"}, 'Konto') returning id`;
    const add = async (date: string, amount: number, text: string, key: string, cat: string | null = null, cp: string | null = null, hint: string | null = null) => {
      const [t] = await sql`insert into transactions (household_id, account_id, file_id, booking_date, amount, text, details, counterparty, category_hint, category_id, fx, boxes, dedupe_key)
        values (${hid(sql, owner)}, ${acc!.id}, ${fileId}, ${date}, ${amount}, ${text}, ${["d1", "d2"]}, ${cp}, ${hint}, ${cat}, ${null}, ${sql.json([{ page: 1 }])}, ${key}) returning id`;
      return t!.id as string;
    };
    return { fileId, add };
  };

  test("transactions: file detail rows, search, paging, money as strings", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const owner = "tx-a";
    const { fileId, add } = await seedTxns(sql, owner);
    await add("2025-03-02", -4450, "Pizzeria Roma", "k1", null, "Pizzeria Roma", "restaurant");
    await add("2025-03-05", 5_000_000_001, "Lohn", "k2", "income.salary");
    await add("2025-03-02", -100, "Kaffee", "k3");
    await (await seedTxns(sql, "tx-b")).add("2025-03-02", -1, "Pizzeria Roma", "k1");

    const detail = await call(owner, "GET", `/files/${fileId}`);
    expect(detail.json.transactions.map((t: any) => t.booking_date)).toEqual(["2025-03-02T00:00:00.000Z", "2025-03-02T00:00:00.000Z", "2025-03-05T00:00:00.000Z"]);
    const lohn = detail.json.transactions.find((t: any) => t.text === "Lohn");
    expect(lohn).toEqual({ id: lohn.id, booking_date: "2025-03-05T00:00:00.000Z", value_date: null, amount: "5000000001", text: "Lohn", details: ["d1", "d2"], counterparty: null, category_hint: null, fx: null, boxes: [{ page: 1 }], private: false });

    const all = await call(owner, "GET", "/transactions");
    expect(all.json.transactions).toHaveLength(3);
    expect(all.json.transactions[0].text).toBe("Lohn");
    expect(Object.keys(all.json.transactions[0]).sort()).toEqual(["account", "account_kind", "amount", "booking_date", "category_hint", "category_id", "counterparty", "file_id", "fx", "id", "private", "text"]);
    expect(all.json.transactions[0]).toMatchObject({ amount: "5000000001", account: `${owner}-acc`, account_kind: "account", category_id: "income.salary", file_id: fileId, booking_date: "2025-03-05T00:00:00.000Z" });
    expect((await call(owner, "GET", "/transactions?q=pizz")).json.transactions.map((t: any) => t.text)).toEqual(["Pizzeria Roma"]);
    expect((await call(owner, "GET", "/transactions?q=restaurant")).json.transactions).toHaveLength(1); // category_hint
    expect((await call(owner, "GET", "/transactions?limit=1&offset=1")).json.transactions).toHaveLength(1);
    expect((await call(owner, "GET", "/transactions?limit=9999")).json.transactions).toHaveLength(3);
  });

  test("summary/monthly nets a reimbursement against the month of its expense", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const owner = "sum-a";
    const { add } = await seedTxns(sql, owner);
    await add("2025-03-02", 600000, "Lohn", "s1", "income.salary");
    await add("2025-03-04", -40000, "Migros", "s2", "food.groceries");
    const exp = await add("2025-03-05", -10000, "Kino", "s3", "leisure.culture");
    const inc = await add("2025-04-01", 2500, "Rueckzahlung", "s4", "income.salary");
    await add("2025-04-02", -30000, "Sparen", "s5", "savings.funds");
    await sql`insert into reimbursements (household_id, expense_id, income_id) values (${hid(sql, owner)}, ${exp}, ${inc})`;
    const res = await call(owner, "GET", "/summary/monthly");
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      months: [
        { month: "2025-03", income: "600000", spending: "47500", saved: null },
        { month: "2025-04", income: null, spending: "0", saved: "30000" },
      ],
    });
    expect((await call("sum-empty", "GET", "/summary/monthly")).json).toEqual({ months: [] });
  });
});

integration("backend: ingest tokens and CSV mappings", (db) => {
  test("create, list, revoke; the plain token is shown once and only its hash is stored", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const me = await asOwner(sql, "tok-a");
    const created = await call("tok-a", "POST", "/tokens", { name: "  Pixel  " });
    expect(created.status).toBe(201);
    expect(Object.keys(created.json).sort()).toEqual(["created_at", "id", "name", "token"]);
    expect(created.json.name).toBe("Pixel");
    expect(created.json.token).toStartWith("mf_");
    const [stored] = await sql`select token_hash, household_id, user_id from ingest_tokens where id = ${created.json.id}`;
    expect({ ...stored }).toEqual({ token_hash: hashToken(created.json.token), household_id: me.householdId, user_id: me.userId });
    expect((await call("tok-a", "POST", "/tokens")).json.name).toBe("iPhone");
    expect((await call("tok-a", "POST", "/tokens", { name: "x".repeat(100) })).json.name).toHaveLength(60);

    const list = await call("tok-a", "GET", "/tokens");
    expect(list.json.tokens).toHaveLength(3);
    expect(Object.keys(list.json.tokens[0]).sort()).toEqual(["created_at", "id", "last_used_at", "name"]);
    expect(list.json.tokens[0].last_used_at).toBeNull();
    expect((await call("tok-b", "GET", "/tokens")).json.tokens).toEqual([]);

    expect((await call("tok-b", "DELETE", `/tokens/${created.json.id}`)).status).toBe(404);
    const del = await call("tok-a", "DELETE", `/tokens/${created.json.id}`);
    expect({ status: del.status, json: del.json }).toEqual({ status: 200, json: { revoked: true } });
    expect((await call("tok-a", "DELETE", `/tokens/${created.json.id}`)).status).toBe(404);
    expect((await call("tok-a", "GET", "/tokens")).json.tokens).toHaveLength(2);
  });

  test("POST /api/ingest authenticates by token hash, touches it, ingests as its owner, and refuses a revoked token", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const { json: t } = await call("ing-a", "POST", "/tokens", {});
    const app = ingestRoute(sqlDeps(sql));
    const post = (token: string, bytes: string) => {
      const form = new FormData();
      form.append("file", new File([bytes], "ing.pdf"));
      return app.fetch(new Request("http://x/api/ingest", { method: "POST", body: form, headers: { authorization: `Bearer ${token}` } }));
    };
    const r = await post(t.token, "ing-a bytes");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ queued: 1, duplicate: 0, skipped: 0, message: "Mysium Finance: 1 queued" });
    expect((await sql`select count(*)::int as n from files where household_id = ${hid(sql, 'ing-a')}`)[0]!.n).toBe(1);
    expect((await call("ing-a", "GET", "/tokens")).json.tokens[0].last_used_at).not.toBeNull();
    expect(await (await post(t.token, "ing-a bytes")).json()).toMatchObject({ queued: 0, duplicate: 1 });
    expect((await post("mf_unknown", "x")).status).toBe(401);
    await call("ing-a", "DELETE", `/tokens/${t.id}`);
    expect((await post(t.token, "other bytes")).status).toBe(401);
    expect(await sqlDeps(sql).find(hashToken(t.token))).toBeUndefined();
  });

  test("sqlDeps.find returns the id, user and household of a live token, and ingest skips unsupported names", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const { json: t } = await call("deps-a", "POST", "/tokens", {});
    const me = await asOwner(sql, "deps-a");
    expect({ ...(await sqlDeps(sql).find(hashToken(t.token)))! }).toEqual({ tokenId: t.id, userId: me.userId, householdId: me.householdId });
    expect(await ingest(sql, me, "n.txt", new Uint8Array([1]))).toEqual([{ name: "n.txt", skipped: "not a PDF, camt.053 XML, CSV, image or ZIP" }]);
  });

  test("CSV mappings: list, replace by name, delete, scoped to the owner", async () => {
    const { sql } = db();
    const call = appFor(sql);
    expect((await call("csv-a", "GET", "/csv-mappings")).json).toEqual({ mappings: [] });
    expect((await call("csv-a", "DELETE", "/csv-mappings/none")).json).toEqual({ ok: true });
    expect((await call("csv-a", "PUT", "/csv-mappings", { name: "bad" })).status).toBe(400);
    const put = await call("csv-a", "PUT", "/csv-mappings", mapping);
    expect({ status: put.status, json: put.json }).toEqual({ status: 200, json: { ok: true } });
    expect((await call("csv-a", "PUT", "/csv-mappings", { ...mapping, name: "Second", account: "CH11 1111 1111 1111 1111 1" })).status).toBe(200);
    expect((await call("csv-a", "PUT", "/csv-mappings", { ...mapping, delimiter: "," })).status).toBe(200); // same name replaces and moves last
    const got = (await call("csv-a", "GET", "/csv-mappings")).json.mappings as CsvMapping[];
    expect(got.map((m) => m.name)).toEqual(["Second", "Example Bank"]);
    expect(got[1]!.delimiter).toBe(",");
    expect((await call("csv-b", "GET", "/csv-mappings")).json.mappings).toEqual([]);
    await call("csv-b", "DELETE", "/csv-mappings/Second");
    expect((await call("csv-a", "GET", "/csv-mappings")).json.mappings).toHaveLength(2);
    await call("csv-a", "DELETE", "/csv-mappings/Second");
    expect(((await call("csv-a", "GET", "/csv-mappings")).json.mappings as CsvMapping[]).map((m) => m.name)).toEqual(["Example Bank"]);
  });

  test("concurrent PUTs of different mappings all survive", async () => {
    const { sql } = db();
    const call = appFor(sql);
    const names = Array.from({ length: 12 }, (_, i) => `M${i}`);
    const rs = await Promise.all(names.map((name) => call("csv-race", "PUT", "/csv-mappings", { ...mapping, name })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const got = ((await call("csv-race", "GET", "/csv-mappings")).json.mappings as CsvMapping[]).map((m) => m.name).sort();
    expect(got).toEqual([...names].sort());
  });
});
