import "./int-env";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { asOwner, integration, ownerMiddleware } from "./int-support";
import { problemOf } from "./job-problem";
import { jobRoutes } from "./routes/jobs";

// Synthetic data only. `jobs` has no row-level security: the route is all that scopes it.
test("error text becomes a code, never itself", () => {
  expect(problemOf(null)).toBeNull();
  expect(problemOf("encrypted PDF; not sent")).toBe("encrypted");
  expect(problemOf('duplicate key value "MUSTER ANNA" no readable text')).toBe("unknown");
});

integration("background jobs", (db) => {
  test("scoped to the household and to the files the caller sees; no payload or error text; retry is idempotent", async () => {
    const sql = db().sql;
    const anna = await asOwner(sql, "anna");
    const ben = await asOwner(sql, "ben");
    const A = anna.householdId;
    const [bea] = await sql`insert into users (username) values ('bea') returning id`;
    await sql`insert into memberships (household_id, user_id, role) values (${A}, ${bea!.id}, 'member')`;
    const file = async (h: string, name: string, priv: string | null) =>
      (await sql`insert into files (household_id, private_to, sha256, name, mime, size, kind) values (${h}, ${priv}, ${"sha-" + name}, ${name}, 'application/pdf', 1, 'statement') returning id`)[0]!.id as string;
    const shared = await file(A, "gemeinsam.pdf", null);
    const secret = await file(A, "geheim.pdf", anna.userId);
    const other = await file(ben.householdId, "ben.pdf", null);
    const job = async (h: string | null, kind: string, payload: object, status: string, error: string | null = null, requires = "cpu") =>
      Number((await sql`insert into jobs (household_id, kind, payload, status, attempts, error, requires) values (${h}, ${kind}, ${sql.json(payload as never)}, ${status}, ${status === "queued" ? 0 : 5}, ${error}, ${requires}) returning id`)[0]!.id);

    const failed = await job(A, "parse", { fileId: shared, secretNote: "PAYLOAD-SECRET" }, "failed", "MUSTER ANNA CH93 postgres://u:pw@db");
    const hidden = await job(A, "parse", { fileId: secret }, "failed", "encrypted PDF: x");
    const theirs = await job(ben.householdId, "parse", { fileId: other }, "failed", "x");
    const system = await job(null, "scrub", { report: { missing: ["deadbeef"] } }, "failed", "x");
    await job(A, "blob-delete", { sha256: "deadbeef" }, "failed", "x");
    await job(A, "parse", { fileId: crypto.randomUUID() }, "failed", "x"); // a deleted file
    await job(ben.householdId, "parse", { fileId: shared }, "failed", "x"); // another household naming our file
    const llm = await job(A, "extract", { fileId: shared }, "queued", null, "llm");

    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql));
    app.route("/v1", jobRoutes({ name: "p", destination: "d", model: "m", visionModel: null }));
    const call = async (who: string, method: string, path: string) => {
      const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": who } });
      return { status: res.status, text: await res.text() };
    };
    type Listed = { id: number; wait: string | null; problem: string | null };
    const seen = async (who: string) => (JSON.parse((await call(who, "GET", "/jobs")).text) as { jobs: Listed[] }).jobs;
    const ids = async (who: string) => (await seen(who)).map((j) => j.id).sort();

    expect(await ids("anna")).toEqual([failed, hidden, llm].sort());
    expect(await ids("bea")).toEqual([failed, llm].sort());
    expect(await ids("ben")).toEqual([theirs]);
    const annaText = (await call("anna", "GET", "/jobs")).text;
    for (const leak of ["PAYLOAD-SECRET", "MUSTER", "postgres:", "ben.pdf", "deadbeef"]) expect(annaText).not.toContain(leak);
    expect((await call("bea", "GET", "/jobs")).text).not.toContain("geheim");
    const byId = new Map((await seen("anna")).map((j) => [j.id, j]));
    expect(byId.get(failed)!.problem).toBe("unknown");
    expect(byId.get(hidden)!.problem).toBe("encrypted");
    expect(byId.get(llm)!.wait).toBe("not_enabled");

    for (const id of [hidden, theirs, system]) expect((await call("bea", "POST", `/jobs/${id}/retry`)).status).toBe(404);
    expect((await call("ben", "POST", `/jobs/${failed}/retry`)).status).toBe(404);
    expect((await call("anna", "POST", `/jobs/x/retry`)).status).toBe(404);
    expect((await sql`select count(*)::int as n from jobs where status = 'failed'`)[0]!.n).toBe(7);

    const both = await Promise.all([call("anna", "POST", `/jobs/${failed}/retry`), call("bea", "POST", `/jobs/${failed}/retry`)]);
    expect(both.map((r) => JSON.parse(r.text).queued).sort()).toEqual([false, true]);
    const [row] = await sql`select status, attempts, error from jobs where id = ${failed}`;
    expect(row).toMatchObject({ status: "queued", attempts: 0, error: null });

    // A queued job of the same kind and document already exists: the failed one stays, and is not listed.
    const old = await job(A, "parse", { fileId: secret }, "failed", "x");
    await job(A, "parse", { fileId: secret }, "queued");
    expect(JSON.parse((await call("anna", "POST", `/jobs/${old}/retry`)).text).queued).toBe(false);
    expect((await sql`select count(*)::int as n from jobs where status = 'queued' and payload->>'fileId' = ${secret}`)[0]!.n).toBe(1);
    expect(await ids("anna")).not.toContain(old);
  });
});
