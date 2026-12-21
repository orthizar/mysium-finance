import { copyBlobs, LocalStore, storeFromEnv } from "@finance/core";
import { existsSync } from "node:fs";

/**
 * `storage:copy --from local --to s3`: copy every original to the other driver, same keys. Both are
 * configured by the usual environment variables; FINANCE_STORAGE is ignored. Nothing is deleted.
 */
const usage = "usage: storage:copy --from local|s3 --to local|s3 (two different drivers)";
const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const from = option("--from");
const to = option("--to");
const isDriver = (d?: string) => d === "local" || d === "s3";
if (args.length !== 4 || !isDriver(from) || !isDriver(to) || from === to) {
  console.error(usage);
  process.exit(2);
}
try {
  const open = (driver?: string) => storeFromEnv({ ...process.env, FINANCE_STORAGE: driver });
  const source = open(from);
  // An absent directory lists as empty, which would report a successful copy of nothing.
  if (source instanceof LocalStore && !existsSync(source.root)) throw new Error(`${source.root} does not exist; set FINANCE_FILES_DIR`);
  const r = await copyBlobs(source, open(to));
  for (const f of r.failed) console.error(`[storage:copy] ${f.sha256}: ${f.error}`);
  console.log(`[storage:copy] ${from} -> ${to}: ${r.copied} copied, ${r.present} already there, ${r.failed.length} failed`);
  if (r.failed.length) process.exitCode = 1;
} catch (e) {
  console.error(`[storage:copy] failed: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
}
