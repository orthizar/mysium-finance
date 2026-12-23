// Runs the real script on a throwaway copy of the package with a one-table schema.
import { afterAll, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const core = new URL("../", import.meta.url).pathname;
const root = await mkdtemp(join(tmpdir(), "db-generate-test-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const migrations = join(root, "src/db/migrations");
await mkdir(migrations, { recursive: true });
await mkdir(join(root, "scripts"));
await cp(join(core, "scripts/db-generate.ts"), join(root, "scripts/db-generate.ts"));
await cp(join(core, "drizzle.config.ts"), join(root, "drizzle.config.ts"));
await symlink(join(core, "node_modules"), join(root, "node_modules"));

const schema = (columns: string[]) =>
  writeFile(
    join(root, "src/db/schema.ts"),
    `import { pgTable, text } from "drizzle-orm/pg-core";\nexport const t = pgTable("t", { ${columns.map((c) => `${c}: text()`).join(", ")} });\n`,
  );

async function generate(arg: string) {
  const p = Bun.spawn(["bun", "scripts/db-generate.ts", arg], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect({ code, err }).toMatchObject({ code: 0 });
  return out;
}

describe("db:generate", () => {
  test("the snapshot it writes can be read back, column after column", async () => {
    await schema(["a"]);
    await generate("--baseline");
    await schema(["a", "b"]);
    await generate("add_b");
    expect(await generate("again")).toContain("nothing to generate");
    await schema(["a", "b", "c"]);
    await generate("add_c");

    expect((await readdir(migrations)).sort()).toEqual(["001_add_b.sql", "002_add_c.sql"]);
    expect(await Bun.file(join(migrations, "002_add_c.sql")).text()).toBe('ALTER TABLE "t" ADD COLUMN "c" text;');
  }, 60_000);
});
