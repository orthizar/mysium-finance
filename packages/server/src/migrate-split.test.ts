import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The backend and the worker never hold the schema owner's credentials: a one-shot `migrate` service
// does (RFC 0001 stage 3). These tests read the sources and compose.yaml, no database needed.
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const OWNER = /DATABASE_MIGRATE|owner_password|finance_owner|\bmigrate\(|seedCategories|FINANCE_MIGRATE/;

test("backend.ts, worker.ts and the database openers never reference the migration credentials, migrate() or the seed", () => {
  for (const f of ["./backend.ts", "./worker.ts"]) expect({ f, hit: OWNER.exec(read(f))?.[0] }).toEqual({ f, hit: undefined });
  const db = read("./database.ts");
  expect({ f: "database.ts", hit: OWNER.exec(db.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ""))?.[0] }).toEqual({ f: "database.ts", hit: undefined });
});

test("only migrate-cli.ts reads DATABASE_MIGRATE_*, runs migrate() and seeds", () => {
  const cli = read("./migrate-cli.ts");
  expect(cli).toMatch(/DATABASE_MIGRATE_URL/);
  expect(cli).toMatch(/migrate\(/);
  expect(cli).toMatch(/seedCategories\(/);
  expect(cli).not.toMatch(/DATABASE_URL\b(?!_)/); // it never opens the application connection
});

const compose = Bun.YAML.parse(readFileSync(new URL("../../../compose.yaml", import.meta.url), "utf8")) as {
  services: Record<string, { restart?: string; command?: string[]; environment?: Record<string, string>; secrets?: string[]; depends_on?: Record<string, { condition: string }> | string[] }>;
};

test("compose: a one-shot migrate service is the only holder of the owner secret and DATABASE_MIGRATE_*", () => {
  const { migrate, backend, worker, web, db } = compose.services;
  expect(migrate).toBeDefined();
  expect(String(migrate!.restart)).toBe("no");
  expect(migrate!.command).toEqual(["migrate"]);
  expect(migrate!.secrets).toContain("finance_owner_password");
  expect(Object.keys(migrate!.environment ?? {})).toContain("DATABASE_MIGRATE_URL");
  for (const [name, svc] of Object.entries({ backend, worker, web })) {
    const text = JSON.stringify(svc);
    expect({ name, owner: /finance_owner|DATABASE_MIGRATE|FINANCE_MIGRATE/.test(text) }).toEqual({ name, owner: false });
  }
  // The database container creates the roles, so it needs the owner password to set it; nobody else does.
  expect(db!.secrets).toContain("finance_owner_password");
  for (const name of ["backend", "worker"] as const) {
    const dep = compose.services[name]!.depends_on as Record<string, { condition: string }>;
    expect(dep.migrate).toEqual({ condition: "service_completed_successfully" });
  }
});

// release-please rewrites these lines at a release; until then a stale one names an image without the service's command.
test("compose: every server service runs the same image", () => {
  const { migrate, backend, worker } = compose.services as Record<string, { image?: string }>;
  expect(new Set([migrate!.image, backend!.image, worker!.image]).size).toBe(1);
});

test("the init script applies exactly the hardening the integration harness tests against", async () => {
  const { HARDENING } = await import("./int-support");
  const script = read("../../../scripts/postgres-init/10-finance-roles.sh").replace(/\s+/g, " ");
  for (const stmt of HARDENING("@DB@").split(";").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean)) {
    expect(script).toContain(stmt.replace("@DB@", ':"db"'));
  }
});

test("compose: only the worker is given the inference key", () => {
  const { backend, worker, web } = compose.services;
  expect(Object.keys(worker!.environment ?? {})).toContain("FINANCE_LLM_API_KEY_FILE");
  for (const svc of [backend, web]) expect(JSON.stringify(svc)).not.toMatch(/LLM_API_KEY|llm_api_key/);
  expect(Object.keys(backend!.environment ?? {})).toContain("FINANCE_LLM_PROVIDER");
});
