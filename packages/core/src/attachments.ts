/**
 * The tax statement XML attached to a PDF. pdf.js inflates a stream in one go and has no size
 * limit, so a few megabytes can turn into gigabytes. The attachments are therefore read in a
 * subprocess whose memory is watched: it is killed when it grows past the limit, not the worker.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EchSource } from "./parsers/ch/ech0196/source";
import { run } from "./run";

/** Resident memory of the reading process (the runtime and pdf.js take about 150 MB of it). */
export const MAX_ATTACHMENT_RSS = 512 * 1024 * 1024;

const CHILD = new URL("./attachments-child.ts", import.meta.url).pathname;

/** Throws when the attachments cannot be read within the limits of memory and time. */
export async function readAttachments(pdf: Uint8Array, timeoutMs: number): Promise<EchSource | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "finance-attach-"));
  try {
    const file = join(dir, "in.pdf");
    await writeFile(file, pdf);
    const r = await run([process.execPath, CHILD, file], timeoutMs, MAX_ATTACHMENT_RSS);
    if (r.code !== 0) throw new Error("reading the attachments failed");
    return (JSON.parse(r.out) as EchSource | null) ?? undefined;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
