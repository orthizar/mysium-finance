import { LocalStore, keyOf, type BlobStore } from "@finance/core";
import { expect, test } from "bun:test";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { Env } from "./identity";
import { asOwner, integration, ownerMiddleware } from "./int-support";
import { fileRoutes } from "./routes/files";
import { enqueueScrubIfDue, runScrubJob, scrub } from "./scrub";

// The weekly scrub (RFC 0003) against a store of its own. Synthetic data only.

const bytes = (text: string) => new TextEncoder().encode(`synthetic ${text}`);
const later = () => Date.now() + 2 * 24 * 3_600_000;

integration("scrubbing the originals", (db) => {
  const stores: string[] = [];
  const fresh = async () => {
    const root = await mkdtemp(join(tmpdir(), "finance-scrub-"));
    stores.push(root);
    await db().sql`delete from files`;
    return new LocalStore(root);
  };
  const addRow = async (owner: string, sha256: string) => {
    const { householdId } = await asOwner(db().sql, owner);
    const [r] = await db().sql`insert into files (household_id, sha256, name, mime, size, kind) values (${householdId}, ${sha256}, 'a.pdf', 'application/pdf', 1, 'statement') returning id`;
    return r!.id as string;
  };

  test("never deletes a blob; counts old orphans, reports rows without a blob and corrupt blobs", async () => {
    const store = await fresh();
    const kept = (await store.put(bytes("kept"))).sha256;
    const orphan = (await store.put(bytes("orphan"))).sha256;
    const young = (await store.put(bytes("young orphan"))).sha256;
    await utimes(`${store.root}/${keyOf(young)}`, new Date(later()), new Date(later()));
    const corrupt = (await store.put(bytes("corrupt"))).sha256;
    await writeFile(`${store.root}/${keyOf(corrupt)}`, "rotted");
    const gone = "a".repeat(64);
    await addRow("scrub-anna", kept);
    await addRow("scrub-berta", corrupt);
    await addRow("scrub-berta", gone);

    const r = await scrub(db().app, store, { now: later() });
    expect(r).toMatchObject({ orphans: 1, missing: [gone], corrupt: [corrupt], unchecked: [] });
    for (const sha256 of [kept, orphan, young, corrupt]) expect(await store.has({ sha256 })).toBe(true);
    // A corrupt blob stays reported when the sample does not pick it.
    expect((await scrub(db().app, store, { now: later(), sample: 0, recheck: r.corrupt })).corrupt).toEqual([corrupt]);
  });

  test("keeps another instance's blobs in a shared store, and everything after a database is recreated", async () => {
    const store = await fresh();
    const ours = (await store.put(bytes("ours"))).sha256;
    const theirs = (await store.put(bytes("another instance"))).sha256;
    await addRow("scrub-gina", ours);
    expect((await scrub(db().app, store, { now: later() })).orphans).toBe(1);
    await db().sql`delete from files`;
    expect((await scrub(db().app, store, { now: later() })).orphans).toBe(2);
    for (const sha256 of [ours, theirs]) expect(await store.has({ sha256 })).toBe(true);
  });

  test("a failed listing or lookup ends the run", async () => {
    const store = await fresh();
    const kept = (await store.put(bytes("kept 2"))).sha256;
    const orphan = (await store.put(bytes("orphan 2"))).sha256;
    await addRow("scrub-carl", kept);
    const broken: BlobStore = Object.assign(Object.create(store), {
      list: async function* () {
        yield { sha256: orphan, modified: new Date(0) };
        throw new Error("listing failed");
      },
    });
    expect(scrub(db().app, broken, { now: later() })).rejects.toThrow("listing failed");
    await db().sql`alter policy owner_read on files rename to owner_read_off`;
    try {
      expect(scrub(db().app, store, { now: later() })).rejects.toThrow("cannot see every row");
      await Bun.sleep(300);
    } finally {
      await db().sql`alter policy owner_read_off on files rename to owner_read`;
    }
    expect(await store.has({ sha256: orphan })).toBe(true);
  });

  test("is queued weekly, and /status shows a household admin findings about visible files only", async () => {
    const store = await fresh();
    const gone = "b".repeat(64);
    const mine = await addRow("scrub-dora", gone);
    const theirs = await addRow("scrub-ella", gone);
    await Promise.all([enqueueScrubIfDue(db().app), enqueueScrubIfDue(db().app)]);
    const queued = await db().sql`select id from jobs where kind = 'scrub'`;
    expect(queued).toHaveLength(1);
    await runScrubJob(db().app, queued[0]!.id as number, store);
    await db().sql`update jobs set status = 'done' where id = ${queued[0]!.id}`;
    await enqueueScrubIfDue(db().app);
    expect((await db().sql`select count(*)::int n from jobs where kind = 'scrub'`)[0]!.n).toBe(1);

    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(db().sql));
    app.route("/v1", fileRoutes());
    const status = async (owner: string) => ((await (await app.request("/v1/status", { headers: { "x-owner": owner } })).json()) as any).storage;
    const mineOnly = await status("scrub-dora");
    expect(mineOnly).toEqual({ checkedAt: expect.any(String), missing: [{ id: mine, name: "a.pdf" }], corrupt: [], unchecked: [] });
    expect((await status("scrub-fritz")).missing).toEqual([]);
    expect(JSON.stringify(mineOnly)).not.toContain(gone);
    expect(JSON.stringify(mineOnly)).not.toContain(theirs);

    // A member who is not an admin gets no report at all.
    const dora = await asOwner(db().sql, "scrub-dora");
    const emil = await asOwner(db().sql, "scrub-emil");
    await db().sql`delete from memberships where user_id = ${emil.userId}`;
    await db().sql`insert into memberships (household_id, user_id, role) values (${dora.householdId}, ${emil.userId}, 'member')`;
    expect(await status("scrub-emil")).toBeUndefined();

    await db().sql`update jobs set created_at = now() - interval '8 days' where kind = 'scrub'`;
    await enqueueScrubIfDue(db().app);
    expect((await db().sql`select count(*)::int n from jobs where kind = 'scrub'`)[0]!.n).toBe(2);
    for (const root of stores) await rm(root, { recursive: true, force: true });
  });
});
