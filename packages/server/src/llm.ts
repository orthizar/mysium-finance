import { Busy, inferenceTargetFromEnv, jobs, Unavailable, type Gate, type Inference, type Runner, type Sql } from "@finance/core";
import { workerRun, type Run } from "./scope";

/**
 * Model inference on the server side (RFC 0006). Every switch is off by default, and a document
 * leaves only with all that apply: the operator configures a provider (environment), an admin of the
 * household opts in, and for anything private its owner does too. Jobs get their `Inference` from
 * `runLlmJob` and from nowhere else.
 */

/** What the household page shows about the operator's setting: where documents would go. Never the key or a path. */
export interface ProviderInfo {
  name: string;
  destination: string;
  model: string;
  visionModel: string | null;
}

export function providerInfo(env: Record<string, string | undefined> = process.env): ProviderInfo | null {
  const c = inferenceTargetFromEnv(env);
  return c && { name: c.provider, destination: new URL(c.baseUrl).host, model: c.model, visionModel: c.visionModel ?? null };
}

/** An opt-in was withdrawn: the job waits, and costs no attempt. */
export class NotOptedIn extends Error {
  constructor(why = "no opt-in to model inference for this document") {
    super(why);
  }
}

export async function mayProcess(sql: Runner, householdId: string, fileId: string): Promise<boolean> {
  const [r] = await sql`select llm_file_allowed(${householdId}, ${fileId}) as ok`;
  return r?.ok === true;
}

/** `inference`, asking `allowed` again before every call that carries a document. */
export function consented(inference: Inference, allowed: () => Promise<boolean>): Inference {
  const ask = async () => {
    if (!(await allowed())) throw new NotOptedIn();
  };
  const vision = inference.vision?.bind(inference);
  return {
    id: inference.id,
    complete: async (req) => (await ask(), inference.complete(req)),
    vision: vision && (async (req, images) => (await ask(), vision(req, images))),
    available: (signal) => inference.available(signal),
  };
}

/**
 * A job that needs a model: receipts (./receipts.ts), later the layout fallback (#24).
 * Its payload names one document, `fileId`, and it sends the model nothing but that document: the
 * opt-ins are checked for that file.
 */
export type LlmHandler = (run: Run, job: jobs.Job<any>, inference: Inference) => Promise<void>;

/**
 * Run one due `llm` job, if the provider answers and there is one that may be processed. Returns
 * false when there was nothing to do. While the gate is closed nothing is claimed, so jobs wait
 * without spending attempts. `Busy` (429, 503, 529) is free, closes the gate and delays the job longer each
 * time in a row. Another
 * `Unavailable` is free only if the provider then does not answer the check either; otherwise it is
 * this job that fails, and it spends an attempt.
 */
export async function runLlmJob(sql: Sql, inference: Inference, gate: Gate, handlers: Record<string, LlmHandler>): Promise<boolean> {
  const kinds = Object.keys(handlers);
  if (!kinds.length || !(await gate.open())) return false;
  const job = await jobs.claimLlm(sql, kinds);
  if (!job) return false;
  const householdId = job.householdId!; // claimLlm never returns a job without one
  try {
    await handlers[job.kind]!(workerRun(sql, householdId), job, consented(inference, () => mayProcess(sql, householdId, job.payload.fileId as string)));
    await jobs.complete(sql, job.id);
    console.log(`[worker] ${job.kind} #${job.id} ok`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    if (e instanceof Busy) gate.trip();
    const free = e instanceof NotOptedIn || (e instanceof Unavailable && !(e instanceof Busy) && !(await gate.recheck()));
    await jobs.fail(sql, job.id, msg, e instanceof Busy ? "busy" : !free);
  }
  return true;
}
