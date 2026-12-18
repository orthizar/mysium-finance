import { expect, test } from "bun:test";
import type { Sql } from "@finance/core";
import { Hono } from "hono";
import { money } from "./money";

// The netting SQL itself is pinned on a real database (money-routes.int.test.ts and money.int.test.ts).
// What needs no database: a malformed month is refused before any query is sent.
test("/insights refuses a malformed month before touching the database", async () => {
  let touched = 0;
  const trap = new Proxy(() => {}, {
    apply() {
      touched++;
      throw new Error("database used");
    },
    get(_t, prop) {
      if (prop === "options") return { parsers: {}, serializers: {} };
      return () => {
        touched++;
        throw new Error(`database used: ${String(prop)}`);
      };
    },
  });
  const app = new Hono<{ Variables: { userId: string; householdId: string } }>();
  app.use("*", async (c, next) => {
    c.set("userId", "u1");
    c.set("householdId", "h1");
    await next();
  });
  app.route("/", money(trap as unknown as Sql));
  for (const m of ["2025-13", "2025-4", "x", "2025-04-01", "2025-00"]) {
    expect((await app.request(`/insights?month=${m}`)).status).toBe(400);
  }
  expect(touched).toBe(0);
});
