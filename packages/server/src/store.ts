import { mkdir } from "node:fs/promises";

/** Originals are kept forever, content-addressed: <root>/<ab>/<sha256>. */
/** Read on each call, not at import, so one process (the test runner) can point it at a temporary directory. */
export const filesDir = () => process.env.FINANCE_FILES_DIR ?? "/data/files";

export const pathOf = (sha: string) => `${filesDir()}/${sha.slice(0, 2)}/${sha}`;

export async function put(bytes: Uint8Array): Promise<string> {
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const p = pathOf(sha);
  if (!(await Bun.file(p).exists())) {
    await mkdir(`${filesDir()}/${sha.slice(0, 2)}`, { recursive: true });
    await Bun.write(p, bytes);
  }
  return sha;
}
