import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { S3Client } from "bun";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobNotFoundError, copyBlobs, LocalStore, S3Store, sha256Of, storeFromEnv, type BlobRef, type BlobStore } from ".";

/**
 * Both drivers run the same contract. S3 runs against an in-process fake, which can also fail on
 * demand; set FINANCE_TEST_S3_ENDPOINT (with _ACCESS_KEY_ID, _SECRET_ACCESS_KEY and an existing
 * _BUCKET) to run the contract against a real throwaway server such as MinIO too.
 */
const bytesOf = (s: string) => new TextEncoder().encode(s);
const absent = { sha256: sha256Of(bytesOf("never stored")) };
const tmp = mkdtempSync(join(tmpdir(), "finance-storage-"));
const dir = () => mkdtempSync(join(tmp, "d-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const listed = async (store: BlobStore) => {
  const out: BlobRef[] = [];
  for await (const r of store.list()) out.push(r);
  return out.map((r) => r.sha256).sort();
};

/** Enough of the S3 API for Bun's client, path-style, one bucket. */
function fakeS3() {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const state = { pageSize: 2, deny: false, truncate: false, puts: 0 };
  const xml = (body: string, status = 200) => new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status, headers: { "content-type": "application/xml" } });
  const error = (code: string, status: number) => xml(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`, status);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const [, bucket, ...rest] = url.pathname.split("/");
      const key = decodeURIComponent(rest.join("/"));
      if (state.deny) return error("AccessDenied", 403);
      if (bucket !== "originals") return error("NoSuchBucket", 404);
      if (!key && url.searchParams.get("list-type") === "2") {
        const after = url.searchParams.get("continuation-token") ?? "";
        const all = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get("prefix") ?? "") && k > after).sort();
        const page = all.slice(0, state.pageSize);
        const more = all.length > page.length;
        return xml(`<ListBucketResult><Name>originals</Name><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : ""}${page.map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k)!.length}</Size></Contents>`).join("")}</ListBucketResult>`);
      }
      if (req.method === "PUT") {
        const body = new Uint8Array(await req.arrayBuffer());
        state.puts++;
        objects.set(key, state.truncate ? body.slice(0, -1) : body);
        return new Response(null, { headers: { etag: '"x"' } });
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      const body = objects.get(key);
      if (!body) return error("NoSuchKey", 404);
      return new Response(req.method === "HEAD" ? null : body, { headers: { "content-length": String(body.length), etag: '"x"', "last-modified": new Date(0).toUTCString() } });
    },
  });
  return { server, objects, state, endpoint: `http://127.0.0.1:${server.port}` };
}

const fake = fakeS3();
afterAll(() => fake.server.stop(true));
const s3Env = (prefix: string, endpoint = fake.endpoint) => ({
  FINANCE_STORAGE: "s3",
  FINANCE_S3_ENDPOINT: endpoint,
  FINANCE_S3_BUCKET: "originals",
  FINANCE_S3_ACCESS_KEY_ID: "test-key",
  FINANCE_S3_SECRET_ACCESS_KEY: "test-secret",
  FINANCE_S3_PREFIX: prefix,
});

function contract(name: string, make: () => BlobStore, big = 3 * 1024 * 1024) {
  describe(`${name}: BlobStore`, () => {
    let store: BlobStore;
    beforeAll(() => {
      store = make();
    });

    test("check passes and leaves nothing to list", async () => {
      await store.check();
      expect(await listed(store)).toEqual([]);
    });

    test("put, has, get, stream, list, delete", async () => {
      expect(await listed(store)).toEqual([]);
      const a = await store.put(bytesOf("Pizzeria Roma"));
      expect(a).toEqual({ sha256: sha256Of(bytesOf("Pizzeria Roma")), size: 13 });
      expect(await store.has(a)).toBe(true);
      expect(new TextDecoder().decode(await store.get(a))).toBe("Pizzeria Roma");
      expect(await new Response(await store.stream(a)).text()).toBe("Pizzeria Roma");
      expect(await store.put(bytesOf("Pizzeria Roma"))).toEqual(a);
      const rest = [await store.put(bytesOf("two")), await store.put(bytesOf("three")), await store.put(new Uint8Array(0))];
      expect(await listed(store)).toEqual([a, ...rest].map((r) => r.sha256).sort());
      expect((await store.get(rest[2]!)).length).toBe(0);
      for (const r of [a, ...rest]) await store.delete(r);
      expect(await store.has(a)).toBe(false);
      expect(await listed(store)).toEqual([]);
    });

    test("concurrent puts of one blob, and a large one", async () => {
      const bytes = new Uint8Array(big);
      for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
      const all = await Promise.all(Array.from({ length: 5 }, () => store.put(bytes)));
      expect(new Set(all.map((r) => r.sha256)).size).toBe(1);
      expect(sha256Of(await store.get(all[0]!))).toBe(all[0]!.sha256);
      expect(sha256Of(new Uint8Array(await new Response(await store.stream(all[0]!)).arrayBuffer()))).toBe(all[0]!.sha256);
      expect(await listed(store)).toEqual([all[0]!.sha256]);
      await store.delete(all[0]!);
    }, 60_000);

    test("a missing blob: not there, get and stream refuse, delete does not", async () => {
      expect(await store.has(absent)).toBe(false);
      await expect(store.get(absent)).rejects.toThrow(BlobNotFoundError);
      await expect(store.stream(absent)).rejects.toThrow(BlobNotFoundError);
      await store.delete(absent);
    });

    test("a ref that is not a hash never becomes a path or key", async () => {
      for (const sha256 of ["../../etc/passwd", "AB".repeat(32), ""]) {
        await expect(store.get({ sha256 })).rejects.toThrow("not a SHA-256 hash");
        await expect(store.delete({ sha256 })).rejects.toThrow("not a SHA-256 hash");
      }
    });
  });
}

contract("local", () => new LocalStore(dir()));
contract("local, root not created yet", () => new LocalStore(join(dir(), "not", "yet")));
contract("s3 (fake)", () => storeFromEnv(s3Env("")));
contract("s3 (fake, prefix)", () => storeFromEnv(s3Env("/finance/prod/")));

const real = process.env.FINANCE_TEST_S3_ENDPOINT;
if (real) {
  contract(
    "s3 (real server)",
    () => storeFromEnv({ ...process.env, FINANCE_STORAGE: "s3", FINANCE_S3_ENDPOINT: real, FINANCE_S3_BUCKET: process.env.FINANCE_TEST_S3_BUCKET, FINANCE_S3_ACCESS_KEY_ID: process.env.FINANCE_TEST_S3_ACCESS_KEY_ID, FINANCE_S3_SECRET_ACCESS_KEY: process.env.FINANCE_TEST_S3_SECRET_ACCESS_KEY, FINANCE_S3_PREFIX: `test-${crypto.randomUUID()}` }),
    40 * 1024 * 1024,
  );
  test("s3 (real server): wrong credentials and a missing bucket are errors, not missing blobs", async () => {
    const config = { endpoint: real, region: "us-east-1", prefix: "", accessKeyId: process.env.FINANCE_TEST_S3_ACCESS_KEY_ID!, secretAccessKey: process.env.FINANCE_TEST_S3_SECRET_ACCESS_KEY!, bucket: process.env.FINANCE_TEST_S3_BUCKET! };
    for (const store of [new S3Store({ ...config, secretAccessKey: "wrong" }), new S3Store({ ...config, bucket: "no-such-bucket" })]) {
      await expect(store.put(bytesOf("x"))).rejects.toThrow();
      await expect(listed(store)).rejects.toThrow();
    }
    await expect(new S3Store({ ...config, secretAccessKey: "wrong" }).has(absent)).rejects.toThrow();
  });
}

test("s3: a wrong bucket is an error, not a missing blob", async () => {
  const store = storeFromEnv({ ...s3Env(""), FINANCE_S3_BUCKET: "typo" });
  await expect(store.has(absent)).rejects.toThrow("NoSuchBucket");
  await expect(store.stream(absent)).rejects.toThrow("NoSuchBucket");
});

describe("local layout and partial writes", () => {
  test("writes <ab>/<sha256>, as before, and leaves no temporary file", async () => {
    const root = dir();
    const { sha256 } = await new LocalStore(root).put(bytesOf("layout"));
    expect(readdirSync(join(root, sha256.slice(0, 2)))).toEqual([sha256]);
  });

  test("a truncated file from an interrupted write is replaced", async () => {
    const root = dir();
    const sha = sha256Of(bytesOf("whole document"));
    mkdirSync(join(root, sha.slice(0, 2)));
    writeFileSync(join(root, sha.slice(0, 2), sha), "whole");
    const store = new LocalStore(root);
    await store.put(bytesOf("whole document"));
    expect(new TextDecoder().decode(await store.get({ sha256: sha }))).toBe("whole document");
  });

  test("temporary and foreign files are not blobs", async () => {
    const root = dir();
    const store = new LocalStore(root);
    const { sha256 } = await store.put(bytesOf("one"));
    writeFileSync(join(root, sha256.slice(0, 2), `${sha256}.tmp-abc`), "x");
    writeFileSync(join(root, "README"), "x");
    mkdirSync(join(root, "lost+found"));
    expect(await listed(store)).toEqual([sha256]);
  });

  test("a failed write throws and leaves nothing behind", async () => {
    const root = dir();
    const sha = sha256Of(bytesOf("blocked"));
    // A directory where the blob belongs: the rename fails.
    mkdirSync(join(root, sha.slice(0, 2), sha, "x"), { recursive: true });
    await expect(new LocalStore(root).put(bytesOf("blocked"))).rejects.toThrow();
    expect(readdirSync(join(root, sha.slice(0, 2)))).toEqual([sha]);
  });

  // Root ignores file modes, so this cannot fail there.
  test.skipIf(process.getuid?.() === 0)("an unreadable blob or root is an error, not an absent blob", async () => {
    const root = dir();
    const store = new LocalStore(root);
    const ref = await store.put(bytesOf("secret"));
    const path = join(root, ref.sha256.slice(0, 2), ref.sha256);
    chmodSync(path, 0);
    await expect(store.stream(ref)).rejects.toThrow("EACCES");
    await expect(store.get(ref)).rejects.toThrow("EACCES");
    chmodSync(root, 0);
    await expect(store.has(ref)).rejects.toThrow("EACCES");
    await expect(listed(store)).rejects.toThrow("EACCES");
    chmodSync(root, 0o755);
  });
});

describe("startup check", () => {
  test("local: a root that is a file, or not writable, is refused by name", async () => {
    const file = join(dir(), "files");
    writeFileSync(file, "x");
    await expect(new LocalStore(file).check()).rejects.toThrow(`FINANCE_FILES_DIR "${file}"`);
    if (process.getuid?.() === 0) return; // root writes anywhere
    const readonly = dir();
    chmodSync(readonly, 0o500);
    try {
      await expect(new LocalStore(readonly).check()).rejects.toThrow("EACCES");
    } finally {
      chmodSync(readonly, 0o700);
    }
  });

  test("local, in a container: the image's data directory must be on a mount, another one is warned about", async () => {
    const root = realpathSync(dir());
    const table = join(dir(), "mountinfo");
    const mounts = (...points: string[]) => writeFileSync(table, ["/", ...points].map((p, i) => `${i} 1 0:${i} / ${p} rw - ext4 x rw`).join("\n"));
    const check = (volumeDir?: string) => new LocalStore(root, { volumeDir, mountinfo: table }).check();

    mounts("/elsewhere", `${root}-other`);
    await expect(check(root)).rejects.toThrow("not on a mounted volume");
    await check(); // outside an image nothing is asked
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await check("/data/files");
    expect(warn.mock.calls.join()).toContain("not on a mounted volume");
    warn.mockClear();
    for (const point of [root, join(root, "..")]) {
      mounts(realpathSync(point).replaceAll(" ", "\\040"));
      await check(root);
    }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test("s3: a missing bucket or refused credentials are named, without the secret", async () => {
    await expect(storeFromEnv({ ...s3Env(""), FINANCE_S3_BUCKET: "typo" }).check()).rejects.toThrow('bucket "typo"');
    fake.state.deny = true;
    try {
      const message = await storeFromEnv(s3Env("")).check().then(() => "", (e: Error) => e.message);
      expect(message).toContain("AccessDenied");
      expect(message).not.toContain("test-secret");
    } finally {
      fake.state.deny = false;
    }
  });
});

describe("s3 failures", () => {
  test("a short stored object fails the put, and the next put replaces it", async () => {
    const store = storeFromEnv(s3Env("short"));
    fake.state.truncate = true;
    try {
      await expect(store.put(bytesOf("cut off"))).rejects.toThrow("S3 stored 6 bytes of 7");
    } finally {
      fake.state.truncate = false;
    }
    const { sha256 } = await store.put(bytesOf("cut off"));
    expect(new TextDecoder().decode(await store.get({ sha256 }))).toBe("cut off");
  });

  test("an object of the wrong size is written again; a whole one is not", async () => {
    const store = storeFromEnv(s3Env("again"));
    const sha = sha256Of(bytesOf("document"));
    fake.objects.set(`again/${sha.slice(0, 2)}/${sha}`, bytesOf("doc"));
    await store.put(bytesOf("document"));
    expect((await store.get({ sha256: sha })).length).toBe(8);
    const puts = fake.state.puts;
    await store.put(bytesOf("document"));
    expect(fake.state.puts).toBe(puts);
  });

  test("access denied is an error everywhere, never 'no such blob'", async () => {
    const store = storeFromEnv(s3Env(""));
    fake.state.deny = true;
    try {
      for (const call of [() => store.put(bytesOf("x")), () => store.has(absent), () => store.get(absent), () => store.stream(absent), () => store.delete(absent), () => listed(store)]) {
        const e = await call().then(() => undefined, (e: Error) => e);
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(BlobNotFoundError);
        expect(e!.message).not.toContain("test-secret");
      }
    } finally {
      fake.state.deny = false;
    }
  });

  test("an unreachable endpoint is an error", async () => {
    const store = storeFromEnv(s3Env("", "http://127.0.0.1:1"));
    await expect(store.has(absent)).rejects.toThrow();
    await expect(store.put(bytesOf("x"))).rejects.toThrow();
  }, 30_000);
});

describe("storeFromEnv", () => {
  test("local by default, in FINANCE_FILES_DIR; empty values count as unset", () => {
    expect((storeFromEnv({}) as LocalStore).root).toBe("/data/files");
    expect((storeFromEnv({ FINANCE_STORAGE: "", FINANCE_FILES_DIR: "" }) as LocalStore).root).toBe("/data/files");
    expect((storeFromEnv({ FINANCE_STORAGE: "local", FINANCE_FILES_DIR: "/x" }) as LocalStore).root).toBe("/x");
  });

  test("s3 with secrets from files", () => {
    const d = dir();
    writeFileSync(join(d, "id"), "test-key\n");
    writeFileSync(join(d, "secret"), "test-secret\n");
    const env = { ...s3Env(""), FINANCE_S3_ACCESS_KEY_ID: "", FINANCE_S3_SECRET_ACCESS_KEY: undefined, FINANCE_S3_ACCESS_KEY_ID_FILE: join(d, "id"), FINANCE_S3_SECRET_ACCESS_KEY_FILE: join(d, "secret") };
    expect(storeFromEnv(env)).toBeInstanceOf(S3Store);
  });

  test("refuses what is missing or ambiguous, naming the variable and never the value", () => {
    const d = dir();
    writeFileSync(join(d, "empty"), "\n");
    const cases: [Record<string, string | undefined>, string][] = [
      [{ FINANCE_STORAGE: "S3" }, 'FINANCE_STORAGE must be "local" or "s3"'],
      [{ ...s3Env(""), FINANCE_S3_ENDPOINT: "" }, "FINANCE_S3_ENDPOINT is not set"],
      [{ ...s3Env(""), FINANCE_S3_BUCKET: undefined }, "FINANCE_S3_BUCKET is not set"],
      [{ ...s3Env(""), FINANCE_S3_ACCESS_KEY_ID: "" }, "FINANCE_S3_ACCESS_KEY_ID or FINANCE_S3_ACCESS_KEY_ID_FILE is not set"],
      [{ ...s3Env(""), FINANCE_S3_SECRET_ACCESS_KEY_FILE: join(d, "empty") }, "set only one of FINANCE_S3_SECRET_ACCESS_KEY and"],
      [{ ...s3Env(""), FINANCE_S3_SECRET_ACCESS_KEY: "", FINANCE_S3_SECRET_ACCESS_KEY_FILE: join(d, "nope") }, "cannot read FINANCE_S3_SECRET_ACCESS_KEY_FILE"],
      [{ ...s3Env(""), FINANCE_S3_SECRET_ACCESS_KEY: "", FINANCE_S3_SECRET_ACCESS_KEY_FILE: join(d, "empty") }, "FINANCE_S3_SECRET_ACCESS_KEY_FILE names an empty file"],
    ];
    for (const [env, message] of cases) {
      expect(() => storeFromEnv(env)).toThrow(message);
      expect(() => storeFromEnv(env)).not.toThrow("test-secret");
    }
  });

  test("a key pasted into a _FILE variable is not repeated by the read error", () => {
    for (const pasted of ["pasted-key-0123456789", "k".repeat(5000)]) {
      const env = { ...s3Env(""), FINANCE_S3_SECRET_ACCESS_KEY: "", FINANCE_S3_SECRET_ACCESS_KEY_FILE: pasted };
      let thrown: Error | undefined;
      try {
        storeFromEnv(env);
      } catch (e) {
        thrown = e as Error;
      }
      expect(thrown?.message).toMatch(/^cannot read FINANCE_S3_SECRET_ACCESS_KEY_FILE: E[A-Z]+$/);
      expect(Bun.inspect(thrown)).not.toContain(pasted);
    }
  });
});

describe("copyBlobs", () => {
  test("copies under the same keys, is safe to repeat, and leaves the source", async () => {
    const root = dir();
    const from = new LocalStore(root);
    const to = storeFromEnv(s3Env("copy"));
    const refs = [await from.put(bytesOf("a")), await from.put(bytesOf("b")), await from.put(bytesOf("c"))];
    expect(await copyBlobs(from, to)).toEqual({ copied: 3, present: 0, failed: [] });
    expect(await copyBlobs(from, to)).toEqual({ copied: 0, present: 3, failed: [] });
    expect(await listed(to)).toEqual(await listed(from));
    expect(await listed(from)).toEqual(refs.map((r) => r.sha256).sort());
    // And back again, into an empty directory.
    const back = new LocalStore(dir());
    expect(await copyBlobs(to, back)).toEqual({ copied: 3, present: 0, failed: [] });
    expect(existsSync(join(back.root, refs[0]!.sha256.slice(0, 2), refs[0]!.sha256))).toBe(true);
  });

  test("a corrupt source blob is reported and not copied; the others are", async () => {
    const root = dir();
    const from = new LocalStore(root);
    const good = await from.put(bytesOf("good"));
    const bad = await from.put(bytesOf("bad"));
    writeFileSync(join(root, bad.sha256.slice(0, 2), bad.sha256), "rot");
    const to = new LocalStore(dir());
    expect(await copyBlobs(from, to)).toEqual({ copied: 1, present: 0, failed: [{ sha256: bad.sha256, error: "source bytes do not match the hash" }] });
    expect(await listed(to)).toEqual([good.sha256]);
  });

  test("a destination that refuses is reported per blob; a source that cannot be listed throws", async () => {
    const from = new LocalStore(dir());
    await from.put(bytesOf("x"));
    fake.state.deny = true;
    try {
      const r = await copyBlobs(from, storeFromEnv(s3Env("denied")));
      expect({ copied: r.copied, failed: r.failed.length }).toEqual({ copied: 0, failed: 1 });
      await expect(copyBlobs(storeFromEnv(s3Env("denied")), from)).rejects.toThrow();
    } finally {
      fake.state.deny = false;
    }
  });
});
