import { expect, test } from "bun:test";
import { hashToken, ingestRoute, newToken, RateLimiter, summarise, type TokenDeps } from "./tokens";

test("tokens are random, prefixed, and hashed to hex", () => {
  const a = newToken();
  const b = newToken();
  expect(a).toStartWith("mf_");
  expect(a).not.toBe(b);
  expect(a.length).toBeGreaterThan(40);
  expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
  expect(hashToken(a)).toBe(hashToken(a));
  expect(hashToken(a)).not.toBe(hashToken(b));
});

test("rate limiter allows max per window", () => {
  const l = new RateLimiter(2, 1000);
  expect(l.allow("k", 0)).toBe(true);
  expect(l.allow("k", 10)).toBe(true);
  expect(l.allow("k", 20)).toBe(false);
  expect(l.allow("other", 20)).toBe(true);
  expect(l.allow("k", 1000)).toBe(true);
});

test("summary message", () => {
  expect(summarise([{ name: "a", id: "1" }, { name: "b", duplicate: true }]).message).toBe(
    "Mysium Finance: 1 queued, 1 already uploaded",
  );
});

function app(limiter?: RateLimiter) {
  const good = newToken();
  const calls: string[] = [];
  const deps: TokenDeps = {
    find: async (h) => (h === hashToken(good) ? { tokenId: "t1", userId: "u1", householdId: "h1" } : undefined),
    touch: async (t) => void calls.push(`touch ${t.tokenId}`),
    ingest: async (who, { name, source, hint }) => (calls.push(`ingest ${who.userId} ${who.householdId} ${name} ${source} ${hint ?? "-"}`), [{ name, id: "f1" }]),
  };
  return { good, calls, app: ingestRoute(deps, limiter) };
}

const upload = (token: string | null, name = "a.pdf") => {
  const form = new FormData();
  form.append("file", new File([new Uint8Array([37, 80, 68, 70])], name));
  return new Request("http://x/api/ingest", {
    method: "POST",
    body: form,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
};

test("ingest refuses missing and unknown tokens", async () => {
  const { app: a, calls } = app();
  expect((await a.fetch(upload(null))).status).toBe(401);
  expect((await a.fetch(upload("mf_wrong"))).status).toBe(401);
  expect(calls).toEqual([]);
});

test("ingest accepts a valid token as its user in its household", async () => {
  const { app: a, good, calls } = app();
  const r = await a.fetch(upload(good));
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ queued: 1, duplicate: 0 });
  expect(calls).toEqual(["ingest u1 h1 a.pdf share -", "touch t1"]);
});

test("ingest hands every file name to the service (XML included), with a valid hint only, and rate-limits", async () => {
  const { app: a, good, calls } = app(new RateLimiter(2, 60_000));
  const hinted = async (hint: string) => {
    const form = new FormData();
    form.append("file", new File(["x"], "camt.xml"));
    form.append("hint", hint);
    return a.fetch(new Request("http://x/api/ingest", { method: "POST", body: form, headers: { authorization: `Bearer ${good}` } }));
  };
  await hinted("statement");
  await hinted("../evil");
  expect(calls.filter((c) => c.startsWith("ingest"))).toEqual(["ingest u1 h1 camt.xml share statement", "ingest u1 h1 camt.xml share -"]);
  expect((await a.fetch(upload(good))).status).toBe(429);
});
