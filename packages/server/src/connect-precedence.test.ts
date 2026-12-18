import { afterAll, expect, test } from "bun:test";
import { connect } from "@finance/core";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// connect(): a password written in the URL wins over the password file (the one-off upgrade start
// with the old superuser). That must never let the application connection pick up the migration or
// superuser credentials. All values below are synthetic.
const dir = mkdtempSync(join(tmpdir(), "finance-pw-"));
const appFile = join(dir, "app");
const ownerFile = join(dir, "owner");
writeFileSync(appFile, "app-secret\n");
writeFileSync(ownerFile, "owner-secret\n");
const pools: ReturnType<typeof connect>[] = [];
const open = (...a: Parameters<typeof connect>) => (pools.push(connect(...a)), pools.at(-1)!);
afterAll(() => Promise.all(pools.map((p) => p.end({ timeout: 1 }))));

test("a password in the URL wins; otherwise the password file is used (trimmed)", () => {
  expect(open("postgres://u:url-secret@127.0.0.1:1/d", appFile).options.pass).toBe("url-secret");
  expect(open("postgres://u@127.0.0.1:1/d", appFile).options.pass).toBe("app-secret");
  expect(open("postgres://u@127.0.0.1:1/d", undefined).options.pass).toBeFalsy();
});

test("the application connection never takes the migration credentials, whatever DATABASE_MIGRATE_* holds", () => {
  const keep = { ...process.env };
  try {
    process.env.DATABASE_URL = "postgres://finance_app@127.0.0.1:1/finance";
    process.env.DATABASE_PASSWORD_FILE = appFile;
    process.env.DATABASE_MIGRATE_URL = "postgres://finance:superuser-secret@127.0.0.1:1/finance";
    process.env.DATABASE_MIGRATE_PASSWORD_FILE = ownerFile;
    const app = open(); // what the backend and the worker open at run time
    expect({ user: app.options.user, pass: app.options.pass }).toEqual({ user: "finance_app", pass: "app-secret" });
    // The migration connection is a separate call with its own URL and file, and only the backend makes it.
    const migrate = open(process.env.DATABASE_MIGRATE_URL, process.env.DATABASE_MIGRATE_PASSWORD_FILE);
    expect({ user: migrate.options.user, pass: migrate.options.pass }).toEqual({ user: "finance", pass: "superuser-secret" });
  } finally {
    for (const k of ["DATABASE_URL", "DATABASE_PASSWORD_FILE", "DATABASE_MIGRATE_URL", "DATABASE_MIGRATE_PASSWORD_FILE"]) {
      if (keep[k] === undefined) delete process.env[k];
      else process.env[k] = keep[k];
    }
  }
});

test("only the backend's startup reads DATABASE_MIGRATE_*; the worker never does", () => {
  const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  expect(src("./worker.ts")).not.toMatch(/MIGRATE/);
  expect(src("./database.ts").match(/DATABASE_MIGRATE/g)!.length).toBeGreaterThan(0);
  const worker = src("./database.ts").slice(src("./database.ts").indexOf("export async function openWorkerDatabase"));
  expect(worker).not.toMatch(/MIGRATE|migrate\(/);
});
