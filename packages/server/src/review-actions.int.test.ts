import type { Extracted, ParsedDoc, Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { addFile, appOf, asOwner, integration, parseFile } from "./int-support";
import { inRequest } from "./request";
import { fileRoutes } from "./routes/files";

// The review inbox actions (RFC 0004). Synthetic data only.
const words: Extracted["pdf"] = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
const extract = async () => ({ pdf: words, ocr: false });
const statement = (over: Record<string, unknown> = {}) =>
  ({
    kind: "account",
    account: "CH93 0076 2011 6238 5295 7",
    reconciled: true,
    checks: [{ name: "opening + entries = closing", ok: true, expected: 0, actual: 0 }],
    opening: 100000,
    closing: 95725,
    periodStart: "2025-01-01",
    periodEnd: "2025-01-31",
    txns: [{ date: "2025-01-10", amount: -4275, text: "Zahlung Pizzeria Roma", details: [], boxes: [] }],
    ...over,
  }) as unknown as ParsedDoc;
const parsed = (doc: ParsedDoc, seen: string[] = []) => (kind: string) => (seen.push(kind), doc);

type Who = { userId: string; householdId: string };
function client(sql: Sql, who: Who) {
  const app = new Hono<Env>();
  app.use("*", async (c, next) => (c.set("userId", who.userId), c.set("householdId", who.householdId), inRequest(appOf(sql), c, next)));
  app.route("/v1", fileRoutes());
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
}

integration("review inbox actions", (db) => {
  const setup = async (owner: string, mime = "application/pdf") => {
    const { sql } = db();
    const who = await asOwner(sql, owner);
    const id = await addFile(sql, owner, "scan.pdf", "unknown", mime, `${owner} bytes`);
    return { sql, id, call: client(sql, who), who };
  };
  const file = async (sql: Sql, id: string) => (await sql`select kind, state, doc_type, detection from files where id = ${id}`)[0]!;
  const booked = async (sql: Sql, id: string) => (await sql`select count(*)::int as n from transactions where file_id = ${id}`)[0]!.n as number;
  const queued = async (sql: Sql, id: string) => (await sql`select count(*)::int as n from jobs where kind = 'parse' and payload->>'fileId' = ${id}`)[0]!.n as number;

  test("'this is a …' forces the parser, books only when its checks pass, and a reparse keeps the choice", async () => {
    const { sql, id, call } = await setup("act-force");
    await parseFile(sql, id, extract);
    expect((await file(sql, id)).state).toBe("unrecognised");
    const detail = await call("GET", `/files/${id}`);
    expect(detail.json.actions.archive).toBe(true);
    expect(detail.json.actions.classify).toContainEqual({ id: "postfinance.rep", kind: "rep" });

    expect((await call("POST", `/files/${id}/classify`, { parser: "postfinance.rep" })).status).toBe(200);
    expect(await queued(sql, id)).toBe(1);
    const seen: string[] = [];
    await parseFile(sql, id, extract, parsed(statement({ reconciled: false }), seen));
    expect(await booked(sql, id)).toBe(0);
    expect(await file(sql, id)).toMatchObject({ kind: "rep", state: "review", doc_type: "postfinance.rep" });

    // A later reparse (a parser upgrade) uses the choice again, although detection finds nothing.
    await parseFile(sql, id, extract, parsed(statement(), seen));
    expect(seen).toEqual(["rep", "rep"]);
    expect(await booked(sql, id)).toBe(1);
    expect((await file(sql, id)).detection).toEqual([{ parser: "postfinance.rep", confidence: 1, reason: "user" }]);

    // Booked: neither action is offered or accepted any more.
    expect((await call("GET", `/files/${id}`)).json.actions).toEqual({ classify: [], archive: false });
    expect((await call("POST", `/files/${id}/archive`)).json.code).toBe("already_parsed");
    expect((await call("POST", `/files/${id}/classify`, { parser: "postfinance.kk" })).status).toBe(409);
  });

  test("the real parser forced on the wrong document ends in review with nothing booked", async () => {
    const { sql, id, call } = await setup("act-wrong");
    await call("POST", `/files/${id}/classify`, { parser: "postfinance.dep" });
    await parseFile(sql, id, extract);
    expect((await file(sql, id)).state).toBe("review");
    expect(await booked(sql, id)).toBe(0);
    await parseFile(sql, id, extract, () => {
      throw new Error("not this document");
    });
    expect((await sql`select error from parses where file_id = ${id} and current`)[0]!.error).toContain("not this document");
  });

  test("a forced evidence parser that does not reconcile stores no trades", async () => {
    const { sql, id, call } = await setup("act-evidence");
    await call("POST", `/files/${id}/classify`, { parser: "postfinance.dep" });
    const trade = { kind: "buy", date: "2025-03-14", isin: "CH0000000001", gross: 1, commission: 0, tax: 0, total: -1 };
    await parseFile(sql, id, extract, parsed({ kind: "evidence", doc: "dep", fields: {}, boxes: [], holdings: [], trades: [trade], checks: [], reconciled: false, txns: [] } as unknown as ParsedDoc));
    expect(await sql`select id from trades where file_id = ${id}`).toHaveLength(0);
  });

  test("'keep as document' archives, no parse job touches it, and picking a parser brings it back", async () => {
    const { sql, id, call } = await setup("act-keep", "text/csv");
    expect((await call("GET", `/files/${id}`)).json.actions).toEqual({ classify: [], archive: true });
    expect((await call("POST", `/files/${id}/archive`)).json).toEqual({ state: "archived" });
    await parseFile(sql, id, extract, parsed(statement()));
    expect((await file(sql, id)).state).toBe("archived");
    expect(await sql`select id from parses where file_id = ${id}`).toHaveLength(0);
    expect((await call("POST", `/files/${id}/classify`, { parser: "postfinance.rep" })).json.code).toBe("unsupported_type");

    const pdf = await setup("act-keep-pdf");
    await pdf.call("POST", `/files/${pdf.id}/archive`);
    expect((await pdf.call("POST", `/files/${pdf.id}/classify`, { parser: "postfinance.rep" })).status).toBe(200);
    expect((await file(sql, pdf.id)).state).toBe("queued");
  });

  test("a job that was already reading writes nothing once the user has decided", async () => {
    const { sql, id, call } = await setup("act-race");
    await parseFile(sql, id, async () => (await call("POST", `/files/${id}/archive`), { pdf: words, ocr: false }), parsed(statement()));
    expect((await file(sql, id)).state).toBe("archived");
    await call("POST", `/files/${id}/classify`, { parser: "postfinance.rep" });
    await parseFile(sql, id, async () => (await call("POST", `/files/${id}/classify`, { parser: "postfinance.kk" }), { pdf: words, ocr: false }), parsed(statement()));
    expect(await booked(sql, id)).toBe(0);
    expect((await file(sql, id)).state).toBe("queued");
  });

  test("unknown parsers, other households and another member's private file are refused", async () => {
    const { sql, id, call, who } = await setup("act-scope");
    expect((await call("POST", `/files/${id}/classify`, { parser: "nope" })).json.code).toBe("unknown_parser");
    expect((await call("POST", `/files/${id}/classify`)).status).toBe(400);

    const other = client(sql, await asOwner(sql, "act-outsider"));
    const [member] = await sql`insert into users (username) values ('act-member') returning id`;
    await sql`insert into memberships (household_id, user_id, role) values (${who.householdId}, ${member!.id}, 'member')`;
    await sql`update files set private_to = ${who.userId} where id = ${id}`;
    const housemate = client(sql, { householdId: who.householdId, userId: member!.id });
    for (const c of [other, housemate]) {
      expect((await c("POST", `/files/${id}/archive`)).status).toBe(404);
      expect((await c("POST", `/files/${id}/classify`, { parser: "postfinance.rep" })).status).toBe(404);
    }
    expect((await file(sql, id)).state).toBe("queued");
    expect((await call("POST", `/files/${id}/archive`)).status).toBe(200);
  });
});
