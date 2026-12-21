import { connect, migrate } from "@finance/core";
import { seedCategories } from "./categorise-job";

/**
 * The one-shot `migrate` service (RFC 0001 stage 3): the only process that holds the schema owner's
 * credentials. It applies the migrations under their advisory lock, seeds the category preset, and
 * exits. The backend and the worker never migrate: they only check that this has run
 * (`openBackendDatabase`, `openWorkerDatabase`), so code running in them has no owner login to use.
 *
 *   DATABASE_MIGRATE_URL            finance_owner (or, once, the old superuser of an existing install)
 *   DATABASE_MIGRATE_PASSWORD_FILE  its password file; a password written in the URL wins
 */
const url = process.env.DATABASE_MIGRATE_URL;
if (!url) {
  console.error("[migrate] DATABASE_MIGRATE_URL is not set: it names the schema owner (finance_owner), docs/architecture.md, Row-level security");
  process.exit(1);
}
const owner = connect(url, process.env.DATABASE_MIGRATE_PASSWORD_FILE);
try {
  await migrate(owner);
  await seedCategories(owner);
  console.log("[migrate] done");
} catch (e) {
  console.error(`[migrate] failed: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  await owner.end({ timeout: 5 });
}
