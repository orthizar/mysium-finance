/** A blob is named by the SHA-256 of its bytes (lower-case hex); where it lives is the driver's business. */
export interface BlobRef {
  sha256: string;
}

/** The originals behind `files` rows (RFC 0003). Blobs are global and content-addressed. */
export interface BlobStore {
  /** For startup: throws, saying what to fix, when the bucket or directory cannot be used. */
  check(): Promise<void>;
  /** Hashes, writes if absent, returns the hash. Idempotent; concurrent puts of one key are safe. */
  put(bytes: Uint8Array): Promise<{ sha256: string; size: number }>;
  /** Throws `BlobNotFoundError` when there is no such blob. */
  get(ref: BlobRef): Promise<Uint8Array>;
  /** Throws `BlobNotFoundError` before returning a stream, so a caller can still answer 404. */
  stream(ref: BlobRef): Promise<ReadableStream<Uint8Array>>;
  has(ref: BlobRef): Promise<boolean>;
  /** Deleting a blob that is not there is not an error. */
  delete(ref: BlobRef): Promise<void>;
  /** For the scrubber: every blob, with when it was last written where the driver knows. */
  list(): AsyncIterable<BlobRef & { modified?: Date }>;
}

export class BlobNotFoundError extends Error {
  constructor(readonly sha256: string) {
    super(`blob ${sha256} is not in the store`);
    this.name = "BlobNotFoundError";
  }
}

export const sha256Of = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** `<ab>/<sha256>`, the layout of both drivers. Anything but a hash is refused, so a key cannot leave the store. */
export function keyOf(sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("not a SHA-256 hash");
  return `${sha256.slice(0, 2)}/${sha256}`;
}
