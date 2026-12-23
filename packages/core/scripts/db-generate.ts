// bun run db:generate <name>        diff schema.ts against db/schema.snapshot.json, write
//                                   db/migrations/NNN_<name>.sql and refresh the snapshot
// bun run db:generate --baseline    write the snapshot for the current schema.ts, discard the SQL
//
// drizzle-kit wants a folder per migration; we keep one file only (schema.snapshot.json). So:
// put it into a temp `out` dir as "the previous migration", let drizzle-kit generate against it,
// then move the new migration.sql to the next NNN_<name>.sql and a fresh full snapshot over the old.
// See docs/rfcs/0002-drizzle.md. Drizzle's own migrator is not used; db/index.ts runs the SQL.
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const dbDir = join(root, "src/db");
const migrationsDir = join(dbDir, "migrations");
const snapshotFile = join(dbDir, "schema.snapshot.json");

const args = process.argv.slice(2);
const baseline = args.includes("--baseline");
const name = args.find((a) => !a.startsWith("--"));
if (!baseline && !name) {
  console.error("usage: bun run db:generate <name>   (lowercase words and underscores, e.g. add_budget_note)");
  process.exit(2);
}
if (name && !/^[a-z][a-z0-9_]*$/.test(name)) {
  console.error(`invalid name "${name}": use lowercase letters, digits and underscores`);
  process.exit(2);
}

/** The next free migration number, one past the highest NNN_ file. */
async function nextNumber(dir: string): Promise<string> {
  const nums = (await readdir(dir)).map((f) => /^(\d{3})_.+\.sql$/.exec(f)?.[1]).filter(Boolean).map(Number);
  return String(Math.max(0, ...nums) + 1).padStart(3, "0");
}

async function run(cmd: string[], env: Record<string, string>) {
  const p = Bun.spawn(cmd, { cwd: root, env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" });
  const code = await p.exited;
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited with ${code}`);
}

const tmp = await mkdtemp(join(tmpdir(), "db-generate-"));
try {
  const previous = "00000000000000_previous";
  if (!baseline) {
    if (!(await Bun.file(snapshotFile).exists())) {
      throw new Error("db/schema.snapshot.json is missing; run `bun run db:generate --baseline` first");
    }
    await mkdir(join(tmp, previous));
    await cp(snapshotFile, join(tmp, previous, "snapshot.json"));
    await writeFile(join(tmp, previous, "migration.sql"), "");
  }
  await run(["bunx", "drizzle-kit", "generate", "--name", baseline ? "baseline" : name!], { DRIZZLE_OUT: tmp });

  const fresh = (await readdir(tmp)).filter((d) => d !== previous);
  if (fresh.length === 0) {
    console.log("schema.ts matches the snapshot: nothing to generate");
    process.exit(0);
  }
  if (fresh.length > 1) throw new Error(`expected one new migration, found ${fresh.join(", ")}`);
  const out = join(tmp, fresh[0]!);

  // After a previous snapshot drizzle-kit writes only the change ("type": "diff"), which the next
  // run cannot start from. Generating from nothing gives the whole schema ("type": "base").
  let base = out;
  if (!baseline) {
    const full = join(tmp, "full");
    await run(["bunx", "drizzle-kit", "generate", "--name", "snapshot"], { DRIZZLE_OUT: full });
    base = join(full, (await readdir(full))[0]!);
  }
  await cp(join(base, "snapshot.json"), snapshotFile);
  if (baseline) {
    console.log("wrote db/schema.snapshot.json (baseline; generated SQL discarded)");
  } else {
    const file = `${await nextNumber(migrationsDir)}_${name}.sql`;
    await cp(join(out, "migration.sql"), join(migrationsDir, file));
    console.log(`wrote db/migrations/${file} and refreshed db/schema.snapshot.json`);
    console.log("review the SQL; hand edits (backfills, functions, grants) go in the same file");
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}
