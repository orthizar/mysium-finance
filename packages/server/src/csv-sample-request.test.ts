import { expect, test } from "bun:test";
import type { Sql } from "@finance/core";
import { Hono } from "hono";
import type { Env } from "./identity";
import { inRequest, limitOf, MAX_CSV_BYTES, MAX_JSON } from "./request";
import { csvRoutes } from "./routes/csv";

// The route that tries a mapping against a sample, behind the request wrapper. No database:
// the pool fails on any use, so a passing request proves no transaction was opened.
const fail = () => {
  throw new Error("the database was used");
};
const noPool = new Proxy(function () {}, { get: fail, apply: fail }) as unknown as Sql;

const app = new Hono<Env>();
app.use("*", (c, next) => inRequest(noPool, c, next));
app.route("/v1", csvRoutes());

const post = (bytes: number) => {
  const sample = Buffer.alloc(bytes, "a;b\n").toString("base64");
  return app.request("/v1/csv-mappings/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sample, delimiter: ";" }) });
};

test("a sample up to the advertised 5 MB is accepted", async () => {
  expect((await post(2 * 1024 * 1024)).status).toBe(200);
  expect((await post(MAX_CSV_BYTES)).status).toBe(200);
});

test("a larger sample is refused", async () => {
  expect((await post(MAX_CSV_BYTES + 1)).status).toBe(413);
  expect((await post(MAX_CSV_BYTES + 1024 * 1024)).status).toBe(413);
});

test("only the sample test gets the larger body", () => {
  const limit = (method: string, path: string) => limitOf({ req: { method, path } } as never);
  expect(limit("POST", "/v1/csv-mappings/test")).toBeGreaterThan((MAX_CSV_BYTES * 4) / 3);
  expect(limit("PUT", "/v1/csv-mappings")).toBe(MAX_JSON);
  expect(limit("DELETE", "/v1/csv-mappings/test")).toBe(MAX_JSON);
});
