import { sha256Of, type BlobStore } from "./types";

export interface CopyResult {
  copied: number;
  present: number;
  failed: { sha256: string; error: string }[];
}

/**
 * Copy every blob of `from` to `to` under the same keys; `from` is not changed. Safe to run again:
 * blobs already there are not uploaded twice, and a partial one is replaced. Every source blob is
 * read and hashed, and one whose bytes no longer match its name is reported, not copied. A failure
 * of one blob does not stop the others; a failure to list the source throws.
 */
export async function copyBlobs(from: BlobStore, to: BlobStore): Promise<CopyResult> {
  const result: CopyResult = { copied: 0, present: 0, failed: [] };
  for await (const ref of from.list()) {
    try {
      const bytes = await from.get(ref);
      if (sha256Of(bytes) !== ref.sha256) throw new Error("source bytes do not match the hash");
      const there = await to.has(ref);
      await to.put(bytes);
      result[there ? "present" : "copied"]++;
    } catch (e) {
      result.failed.push({ sha256: ref.sha256, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}
