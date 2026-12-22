/** Subprocesses for untrusted files: bounded in time, output and, if asked, memory. */
import { readFileSync } from "node:fs";

/** Per-subprocess wall-clock limit; a hung tesseract or pdftoppm is killed. */
export const OCR_TIMEOUT_MS = 120_000;

/**
 * The environment of an OCR subprocess. It is built from scratch, never copied from the worker,
 * so DATABASE_URL, tokens and other secrets do not reach a decoder that parses untrusted files.
 * OMP_THREAD_LIMIT=1: Tesseract uses one thread per process, so a scan cannot saturate the host.
 */
export function childEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = { PATH: env.PATH || "/usr/local/bin:/usr/bin:/bin", OMP_THREAD_LIMIT: "1" };
  if (env.TESSDATA_PREFIX) out.TESSDATA_PREFIX = env.TESSDATA_PREFIX;
  return out;
}

/** Most bytes read from one subprocess stream; beyond it the process is killed. */
export const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

async function readCapped(stream: ReadableStream<Uint8Array>, kill: () => void): Promise<string> {
  const chunks: Uint8Array[] = [];
  let n = 0;
  for await (const c of stream) {
    n += c.length;
    if (n > MAX_OUTPUT_BYTES) {
      kill();
      throw new Error(`subprocess output over ${MAX_OUTPUT_BYTES} bytes`);
    }
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Run a subprocess; it is killed (SIGKILL) and the call rejects when it exceeds `timeoutMs`,
 * or when its resident memory grows past `maxRss` bytes (watched through /proc, so on Linux only).
 */
export async function run(cmd: string[], timeoutMs = OCR_TIMEOUT_MS, maxRss?: number): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: childEnv() });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    p.kill("SIGKILL");
  }, timeoutMs);
  let tooBig = false;
  const watch = maxRss
    ? setInterval(() => {
        try {
          const kb = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.pid}/status`, "utf8"))?.[1];
          if (Number(kb) * 1024 > maxRss) {
            tooBig = true;
            p.kill("SIGKILL");
          }
        } catch {
          // The process has just exited, or there is no /proc.
        }
      }, 5)
    : undefined;
  try {
    const kill = () => p.kill("SIGKILL");
    const [out, err, code] = await Promise.all([readCapped(p.stdout, kill), readCapped(p.stderr, kill), p.exited]);
    if (tooBig) throw new Error(`${cmd[0]} used more than ${maxRss} bytes of memory`);
    if (timedOut) throw new Error(`${cmd[0]} timed out after ${timeoutMs} ms`);
    return { code, out, err };
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
  }
}
