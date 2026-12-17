import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const parsersDir = new URL("./", import.meta.url).pathname;
const pdfFile = new URL("../pdf.ts", import.meta.url).pathname;

/** Sources whose behaviour decides what a parse contains: the parsers and the word extraction. */
export function parserSources(): string[] {
  const own = readdirSync(parsersDir)
    .filter((f) => f.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(f))
    .map((f) => parsersDir + f);
  return [...own, pdfFile].sort();
}

/**
 * Hash of the parser sources. Types and comments are stripped by the transpiler, so a comment
 * or formatting change keeps the version while any change of behaviour does not. Nobody bumps
 * it by hand, so two parser PRs never conflict on it.
 */
export function parserVersion(files: string[] = parserSources()): string {
  const ts = new Bun.Transpiler({ loader: "ts" });
  const h = createHash("sha256");
  for (const f of files) h.update(f.slice(f.lastIndexOf("/") + 1)).update("\0").update(ts.transformSync(readFileSync(f, "utf8"))).update("\0");
  return h.digest("hex").slice(0, 12);
}
