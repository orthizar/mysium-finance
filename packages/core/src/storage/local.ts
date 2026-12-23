import { access, constants, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { BlobNotFoundError, keyOf, sha256Of, type BlobRef, type BlobStore } from "./types";

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/** Blobs as files: `<root>/<ab>/<sha256>`. */
export class LocalStore implements BlobStore {
  /**
   * `volumeDir` is set in a container image (FINANCE_VOLUME_DIR): originals outside a mount are lost
   * with the container. That directory itself must be on one; another one only gets a warning.
   */
  constructor(
    readonly root: string,
    private readonly container: { volumeDir?: string; mountinfo?: string } = {},
  ) {}

  private path(sha256: string) {
    return `${this.root}/${keyOf(sha256)}`;
  }

  /** Creates the directory when it is missing, as `put` would, and writes and removes a file in it. */
  async check() {
    await this.checkWritable();
    await this.checkMounted();
  }

  private async checkMounted() {
    const { volumeDir, mountinfo = "/proc/self/mountinfo" } = this.container;
    if (!volumeDir) return;
    const root = await realpath(this.root);
    if (onMount(root, await readFile(mountinfo, "utf8"))) return;
    const why = `FINANCE_FILES_DIR "${this.root}" is not on a mounted volume: originals would be lost when the container is replaced`;
    if (root === volumeDir) throw new Error(`${why}. Mount a volume there (compose.yaml: files:${volumeDir})`);
    console.warn(`WARNING: ${why}`);
  }

  private async checkWritable() {
    const probe = `${this.root}/.check-${crypto.randomUUID()}`;
    try {
      await mkdir(this.root, { recursive: true });
      await (await open(probe, "wx")).close();
      await unlink(probe);
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      throw new Error(`cannot store originals in FINANCE_FILES_DIR "${this.root}" (${code ?? message}): it must be a directory this process (uid ${process.getuid?.() ?? "?"}) can write to`);
    }
  }

  async put(bytes: Uint8Array) {
    const sha256 = sha256Of(bytes);
    const path = this.path(sha256);
    const done = { sha256, size: bytes.length };
    // A file of another size is a partial write (older versions wrote in place): replace it.
    if ((await sizeOf(path)) === bytes.length) return done;
    const dir = path.slice(0, path.lastIndexOf("/"));
    await mkdir(dir, { recursive: true });
    // Write beside the target, flush, rename: a reader sees the whole blob or none of it.
    const tmp = `${path}.tmp-${crypto.randomUUID()}`;
    try {
      const file = await open(tmp, "wx");
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, path);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
    await syncDir(dir);
    return done;
  }

  async get({ sha256 }: BlobRef) {
    try {
      return new Uint8Array(await readFile(this.path(sha256)));
    } catch (e) {
      throw missing(e) ? new BlobNotFoundError(sha256) : e;
    }
  }

  async stream({ sha256 }: BlobRef) {
    const path = this.path(sha256);
    try {
      await access(path, constants.R_OK);
    } catch (e) {
      throw missing(e) ? new BlobNotFoundError(sha256) : e;
    }
    return Bun.file(path).stream() as ReadableStream<Uint8Array>;
  }

  async has({ sha256 }: BlobRef) {
    return (await sizeOf(this.path(sha256))) !== undefined;
  }

  async delete({ sha256 }: BlobRef) {
    try {
      await unlink(this.path(sha256));
    } catch (e) {
      if (!missing(e)) throw e;
    }
  }

  async *list() {
    for (const dir of await entries(this.root)) {
      if (!/^[0-9a-f]{2}$/.test(dir)) continue;
      for (const name of await entries(`${this.root}/${dir}`)) {
        // Temporary files and anything somebody else put there are not blobs.
        if (!/^[0-9a-f]{64}$/.test(name) || !name.startsWith(dir)) continue;
        const modified = (await statOf(`${this.root}/${dir}/${name}`))?.mtime;
        if (modified) yield { sha256: name, modified }; // else deleted since the directory was read
      }
    }
  }
}

/** Whether `path` or a directory above it, other than `/`, is a mount point (`/proc/self/mountinfo`, field 5). */
function onMount(path: string, mountinfo: string): boolean {
  return mountinfo.split("\n").some((line) => {
    const point = line.split(" ")[4]?.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
    return !!point && point !== "/" && (path === point || path.startsWith(`${point}/`));
  });
}

const sizeOf = async (path: string) => (await statOf(path))?.size;

async function statOf(path: string) {
  try {
    return await stat(path);
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
}

/** A directory that does not exist yet (nothing uploaded) is empty; any other error is one. */
async function entries(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
}

/** Make the rename durable. Some filesystems (network, FUSE) cannot flush a directory. */
async function syncDir(dir: string) {
  try {
    const d = await open(dir, "r");
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  } catch (e) {
    if (!["EINVAL", "ENOTSUP", "ENOSYS", "EPERM", "EISDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
  }
}
