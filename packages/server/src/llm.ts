import { inferenceConfigFromEnv, jobs, Unavailable, type Gate, type Inference, type Sql } from "@finance/core";
import { workerRun, type Run } from "./scope";

/**
 * Model inference on the server side (RFC 0006). Two switches, both off by default, and a document
 * leaves only with both: the operator configures a provider (environment), and an admin of the
 * household opts in. Jobs get their `Inference` from `runLlmJob` and from nowhere else.
 */

/** What the household page shows about the operator's setting: where documents would go. Never the key or a path. */
export interface ProviderInfo {
  name: string;
  destination: string;
  model: string;
  visionModel: string | null;
}

export function providerInfo(env: Record<string, string | undefined> = process.env): ProviderInfo | null {
  const c = inferenceConfigFromEnv(env);
  return c && { name: c.provider, destination: new URL(c.baseUrl).host, model: c.model, visionModel: c.visionModel ?? null };
}

/** The household switched inference off: the job waits, and costs no attempt. */
export class NotOptedIn extends Error {
  constructor() {
    super("the household has not opted in to model inference");
  }
}

export async function optedIn(sql: Sql, householdId: string): Promise<boolean> {
  const [r] = await sql`select household_llm_enabled(${householdId}) as ok`;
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

/** A job that needs a model. None exists yet: receipts (#23) and the layout fallback (#24) add theirs. */
export type LlmHandler = (run: Run, job: jobs.Job<any>, inference: Inference) => Promise<void>;

/**
 * Run one due `llm` job, if the provider answers and a household that opted in has one. Returns
 * false when there was nothing to do. While the gate is closed nothing is claimed, so jobs wait
 * without spending attempts.
 */
export async function runLlmJob(sql: Sql, inference: Inference, gate: Gate, handlers: Record<string, LlmHandler>): Promise<boolean> {
  const kinds = Object.keys(handlers);
  if (!kinds.length || !(await gate.open())) return false;
  const job = await jobs.claimLlm(sql, kinds);
  if (!job) return false;
  const householdId = job.householdId!; // claimLlm never returns a job without one
  try {
    await handlers[job.kind]!(workerRun(sql, householdId), job, consented(inference, () => optedIn(sql, householdId)));
    await jobs.complete(sql, job.id);
    console.log(`[worker] ${job.kind} #${job.id} ok`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    if (e instanceof Unavailable) gate.trip();
    await jobs.fail(sql, job.id, msg, !(e instanceof Unavailable || e instanceof NotOptedIn));
  }
  return true;
}
