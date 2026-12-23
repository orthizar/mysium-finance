import { readFileSync } from "node:fs";
import { LocalStore } from "./local";
import { S3Store } from "./s3";
import type { BlobStore } from "./types";

export * from "./types";
export * from "./copy";
export { LocalStore } from "./local";
export { S3Store, type S3Config } from "./s3";

type Env = Record<string, string | undefined>;

/**
 * The store the environment names: `FINANCE_STORAGE=local` (default) or `s3`. Throws, naming the
 * variable, on anything missing or ambiguous, so a process can fail at startup. An empty variable
 * counts as unset (compose passes empty strings).
 */
export function storeFromEnv(env: Env = process.env): BlobStore {
  const driver = env.FINANCE_STORAGE || "local";
  if (driver === "local") return new LocalStore(env.FINANCE_FILES_DIR || "/data/files", { volumeDir: env.FINANCE_VOLUME_DIR });
  if (driver !== "s3") throw new Error(`FINANCE_STORAGE must be "local" or "s3", not "${driver}"`);
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set (required with FINANCE_STORAGE=s3)`);
    return value;
  };
  const prefix = (env.FINANCE_S3_PREFIX ?? "").split("/").filter(Boolean).join("/");
  return new S3Store({
    endpoint: need("FINANCE_S3_ENDPOINT"),
    bucket: need("FINANCE_S3_BUCKET"),
    region: env.FINANCE_S3_REGION || "us-east-1",
    accessKeyId: secret(env, "FINANCE_S3_ACCESS_KEY_ID"),
    secretAccessKey: secret(env, "FINANCE_S3_SECRET_ACCESS_KEY"),
    prefix: prefix && `${prefix}/`,
  });
}

/** `NAME`, or the trimmed contents of the file `NAME_FILE` names. Errors never carry the value. */
function secret(env: Env, name: string): string {
  const value = env[name];
  const file = env[`${name}_FILE`];
  if (value && file) throw new Error(`set only one of ${name} and ${name}_FILE`);
  if (value) return value;
  if (!file) throw new Error(`${name} or ${name}_FILE is not set (required with FINANCE_STORAGE=s3)`);
  let read: string;
  try {
    read = readFileSync(file, "utf8").trim();
  } catch (e) {
    // The code only: the message quotes the path, and a key pasted into the wrong variable is one.
    throw new Error(`cannot read ${name}_FILE: ${(e as NodeJS.ErrnoException).code ?? "unknown error"}`);
  }
  if (!read) throw new Error(`${name}_FILE names an empty file`);
  return read;
}
