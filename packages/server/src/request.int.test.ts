import { connect, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Env } from "./identity";
import { asOwner, integration } from "./int-support";
import { inRequest, MAX_JSON } from "./request";
import { fileRoutes } from "./routes/files";
import { tokenRoutes } from "./routes/tokens";

// The request body is read, and size-limited, before the transaction opens: a slow or stalled client
// holds no pooled connection. Synthetic data only.

const appWith = (pool: Sql, who: { userId: string; householdId: string }) => {
  const app = new Hono<Env>();
  app.use("*", (c, next) => (c.set("userId", who.userId), c.set("householdId", who.householdId), inRequest(pool, c, next)));
  app.route("/v1", fileRoutes());
  app.route("/v1", tokenRoutes());
  return app;
};

integration("request bodies are read before any transaction", (db) => {
  test("with a pool of one, a stalled upload body blocks nobody and holds no connection", { timeout: 30_000 }, async () => {
    const who = await asOwner(db().sql, "slow-uploader");
    const one = connect(db().appUrl, undefined, 1);
    try {
      const app = appWith(one, who);
      const form = new FormData();
      form.append("file", new File(["slow upload bytes"], "slow.pdf"));
      const res0 = new Response(form);
      const type = res0.headers.get("content-type")!;
      const bytes = new Uint8Array(await res0.arrayBuffer());
      const half = Math.floor(bytes.length / 2);
      let stalled = false;
      let released = false;
      const body = new ReadableStream<Uint8Array>({
        async start(ctl) {
          ctl.enqueue(bytes.subarray(0, half));
          stalled = true;
          await Bun.sleep(2000); // the client stops sending
          released = true;
          ctl.enqueue(bytes.subarray(half));
          ctl.close();
        },
      });
      const upload = app.request(new Request("http://x/v1/files", { method: "POST", body, headers: { "content-type": type }, duplex: "half" } as RequestInit));
      while (!stalled) await Bun.sleep(10);
      await Bun.sleep(200);
      // Nothing is open in the database for it: no session idle in a transaction, none holding a lock.
      const open = await db().sql`select count(*)::int n from pg_stat_activity where usename = 'finance_app' and datname = ${db().name} and state like 'idle in transaction%'`;
      expect(open[0]!.n).toBe(0);
      // And the pool's only connection serves another request meanwhile.
      const t0 = performance.now();
      const other = await app.request("/v1/tokens");
      expect({ status: other.status, fast: performance.now() - t0 < 1000, stillStalled: !released }).toEqual({ status: 200, fast: true, stillStalled: true });
      const done = await upload;
      expect(done.status).toBe(200);
      expect(((await done.json()) as { results: unknown[] }).results).toHaveLength(1);
    } finally {
      await one.end({ timeout: 5 });
    }
  });

  test("a body over the limit is refused with 413 before any connection is used", async () => {
    const who = await asOwner(db().sql, "big-body");
    // A pool that cannot connect: any use of it would be a 500, so a 413 shows none happened.
    const dead = connect("postgres://nobody@127.0.0.1:1/none", undefined, 1);
    try {
      const app = appWith(dead, who);
      const big = JSON.stringify({ name: "x".repeat(MAX_JSON + 10) });
      const withLength = await app.request("/v1/tokens", { method: "POST", body: big, headers: { "content-type": "application/json" } });
      expect(withLength.status).toBe(413);
      // No Content-Length (chunked): the limit is enforced while reading.
      const chunked = new ReadableStream<Uint8Array>({ start(ctl) { ctl.enqueue(new TextEncoder().encode(big)); ctl.close(); } });
      const streamed = await app.request(new Request("http://x/v1/tokens", { method: "POST", body: chunked, headers: { "content-type": "application/json" }, duplex: "half" } as RequestInit));
      expect(streamed.status).toBe(413);
      expect(await streamed.json()).toEqual({ error: "too large" });
    } finally {
      await dead.end({ timeout: 1 });
    }
  });

  test("JSON bodies still reach their handlers from the buffered copy", async () => {
    const who = await asOwner(db().sql, "json-user");
    const app = appWith(db().app, who);
    const res = await app.request("/v1/tokens", { method: "POST", body: JSON.stringify({ name: "Phone" }), headers: { "content-type": "application/json" } });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { name: string }).name).toBe("Phone");
  });
});
