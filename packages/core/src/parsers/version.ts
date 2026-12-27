import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const parsersDir = new URL("./", import.meta.url).pathname;
const ts = new Bun.Transpiler({ loader: "ts" });

/** `entry` and every file it imports at run time (type-only imports do not count). */
function closure(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  for (const { path } of ts.scanImports(readFileSync(entry, "utf8"))) {
    if (!path.startsWith(".")) continue;
    const base = resolve(dirname(entry), path);
    const file = [`${base}.ts`, `${base}/index.ts`].find((f) => existsSync(f));
    if (!file) throw new Error(`parser version: cannot resolve ${path} from ${entry}`);
    closure(file, seen);
  }
  return seen;
}

const allSources = () =>
  (readdirSync(parsersDir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(f))
    .map((f) => parsersDir + f)
    .concat(resolve(parsersDir, "../pdf.ts"), resolve(parsersDir, "../iban.ts"), resolve(parsersDir, "../currency.ts"));

/**
 * Sources whose behaviour decides what a parse by `id` contains. A plug-in: its module, what it
 * imports (shared helpers, word extraction) and the host rules; "camt053" and "csv[:mapping]"
 * are single files. Anything else (no parser for the document) depends on all of them,
 * since any new or changed parser might now read it.
 */
export function parserSources(id?: string): string[] {
  const name = id?.startsWith("csv:") ? "csv" : (id ?? "");
  const single = name === "camt053" || name === "csv";
  const own = single ? `${parsersDir}${name}.ts` : /^[a-z0-9_-]+\.[a-z0-9_-]+$/.test(name) ? `${parsersDir}${name.replace(".", "/")}/index.ts` : "";
  if (!own || !existsSync(own)) return allSources().sort();
  const files = closure(own);
  closure(`${parsersDir}host.ts`, files);
  return [...files].sort();
}

/**
 * Hash of the sources. Types and comments are stripped by the transpiler, so a comment or
 * formatting change keeps the version while any change of behaviour does not. Nobody bumps it
 * by hand, so two parser PRs never conflict on it.
 */
export function hashSources(files: string[]): string {
  const h = createHash("sha256");
  for (const f of files) h.update(relative(parsersDir, f)).update("\0").update(ts.transformSync(readFileSync(f, "utf8"))).update("\0");
  return h.digest("hex").slice(0, 12);
}

const cache = new Map<string, string>();

/** The version stored with a parse by parser `id` (parses.parser). */
export function versionOf(id = ""): string {
  let v = cache.get(id);
  if (!v) cache.set(id, (v = hashSources(parserSources(id))));
  return v;
}
