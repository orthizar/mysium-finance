import { S3Client } from "bun";
import { BlobNotFoundError, keyOf, sha256Of, type BlobRef, type BlobStore } from "./types";

export interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** One deployment-wide prefix in the bucket; empty or ending in `/`. */
  prefix: string;
}

const missing = (e: unknown) => ["NoSuchKey", "NotFound"].includes((e as { code?: string }).code ?? "");

/**
 * Blobs as objects `<prefix><ab>/<sha256>` in one bucket, addressed path-style (MinIO, Garage).
 * No encryption headers are sent: the bucket's default encryption applies.
 */
export class S3Store implements BlobStore {
  private readonly client: S3Client;
  private readonly prefix: string;
  private readonly where: string;

  constructor({ prefix, ...config }: S3Config) {
    this.client = new S3Client({ ...config, virtualHostedStyle: false });
    this.prefix = prefix;
    this.where = `bucket "${config.bucket}" at ${config.endpoint}`;
  }

  private file(sha256: string) {
    return this.client.file(this.prefix + keyOf(sha256));
  }

  /** Lists one key: the endpoint answers, the credentials are accepted and the bucket exists. Writes nothing. */
  async check() {
    try {
      await this.client.list({ prefix: this.prefix, maxKeys: 1 });
    } catch (e) {
      const { code, message } = e as { code?: string; message?: string };
      throw new Error(`cannot use S3 ${this.where} (${code ?? message}): check FINANCE_S3_ENDPOINT, _BUCKET, the credentials and that the server is reachable`);
    }
  }

  async put(bytes: Uint8Array) {
    const sha256 = sha256Of(bytes);
    const done = { sha256, size: bytes.length };
    if ((await this.sizeOf(sha256)) === bytes.length) return done;
    await this.file(sha256).write(bytes);
    const stored = await this.sizeOf(sha256);
    if (stored !== bytes.length) {
      // Not deleted: another upload may have written the whole object meanwhile. The size check above rewrites a short one.
      throw new Error(`S3 stored ${stored ?? "no"} bytes of ${bytes.length} for blob ${sha256}`);
    }
    return done;
  }

  async get({ sha256 }: BlobRef) {
    try {
      return new Uint8Array(await this.file(sha256).arrayBuffer());
    } catch (e) {
      throw missing(e) ? new BlobNotFoundError(sha256) : e;
    }
  }

  async stream({ sha256 }: BlobRef) {
    // Bun's stream reports errors only once it is read, so ask first.
    if ((await this.sizeOf(sha256)) === undefined) throw new BlobNotFoundError(sha256);
    return this.file(sha256).stream() as ReadableStream<Uint8Array>;
  }

  async has({ sha256 }: BlobRef) {
    return (await this.sizeOf(sha256)) !== undefined;
  }

  async delete({ sha256 }: BlobRef) {
    await this.file(sha256).delete();
  }

  async *list() {
    let continuationToken: string | undefined;
    do {
      const page = await this.client.list({ prefix: this.prefix, continuationToken });
      for (const { key, lastModified } of page.contents ?? []) {
        const sha256 = key.slice(key.lastIndexOf("/") + 1);
        if (!/^[0-9a-f]{64}$/.test(sha256) || key !== this.prefix + keyOf(sha256)) continue;
        const modified = lastModified ? new Date(lastModified) : undefined;
        yield { sha256, modified: modified && !Number.isNaN(modified.getTime()) ? modified : undefined };
      }
      continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
      if (page.isTruncated && !continuationToken) throw new Error("S3 listing is truncated but gives no continuation token");
    } while (continuationToken);
  }

  /** The object's size, or undefined when there is none. Every other failure (auth, network) throws. */
  private async sizeOf(sha256: string): Promise<number | undefined> {
    try {
      return (await this.file(sha256).stat()).size;
    } catch (e) {
      if (!missing(e)) throw e;
      // A HEAD 404 has no body, so a wrong bucket looks the same; listing it throws NoSuchBucket.
      await this.client.list({ prefix: this.prefix, maxKeys: 1 });
      return undefined;
    }
  }
}
