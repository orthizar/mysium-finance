// Runs drizzle-kit against schema.ts in a temp dir, for the schema drift tests.
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const coreRoot = new URL("../../", import.meta.url).pathname;
export const snapshotFile = join(coreRoot, "src/db/schema.snapshot.json");

async function kit(args: string[], out: string) {
  const p = Bun.spawn(["bunx", "drizzle-kit", ...args], {
    cwd: coreRoot,
    env: { ...process.env, DRIZZLE_OUT: out },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, output: stdout + stderr };
}

/** The SQL drizzle-kit would write to create schema.ts from an empty database. */
export async function schemaSql(): Promise<string> {
  const out = await mkdtemp(join(tmpdir(), "drizzle-sql-"));
  try {
    const r = await kit(["generate", "--name", "scratch"], out);
    if (r.code !== 0) throw new Error(r.output);
    const [dir] = await readdir(out);
    return await Bun.file(join(out, dir!, "migration.sql")).text();
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

/** Diff schema.ts against the committed snapshot: the SQL of the pending change, or null. */
export async function pendingChange(): Promise<{ sql: string | null; check: { code: number; output: string } }> {
  const out = await mkdtemp(join(tmpdir(), "drizzle-diff-"));
  try {
    const prev = join(out, "00000000000000_previous");
    await mkdir(prev);
    await cp(snapshotFile, join(prev, "snapshot.json"));
    await writeFile(join(prev, "migration.sql"), "");
    const check = await kit(["check"], out);
    const r = await kit(["generate", "--name", "pending"], out);
    if (r.code !== 0) throw new Error(r.output);
    const fresh = (await readdir(out)).filter((d) => d !== "00000000000000_previous");
    return { sql: fresh[0] ? await Bun.file(join(out, fresh[0], "migration.sql")).text() : null, check };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}
