import { jobs, withCtx, type Scoped } from "@finance/core";
import { categoriseHousehold, enqueueCategorise, householdOfJob, type CategorisePayload } from "./categorise-job";
import { openWorkerDatabase } from "./database";
import { parseFile } from "./parse-job";

const sql = await openWorkerDatabase();

/** A job runs inside its household's context (worker flag, no person), so it sees that household's rows, private ones included, and nobody else's. */
const handlers: Record<string, (tx: Scoped, job: jobs.Job<any>) => Promise<void>> = {
  parse: async (tx, job) => {
    await parseFile(tx, job.payload.fileId);
    const [f] = await tx`select household_id from files where id = ${job.payload.fileId}`;
    // One pending categorise per household is enough: it covers every file parsed before it runs.
    if (f) await enqueueCategorise(tx, f.household_id as string);
  },
  categorise: async (tx, job) => {
    const r = await categoriseHousehold(tx, householdOfJob({ householdId: job.householdId, payload: job.payload as CategorisePayload }));
    console.log(`[worker] categorised ${r.labelled}/${r.total}; holdout ${r.applied}/${r.holdout} applied, precision ${r.precision?.toFixed(3) ?? "n/a"}`);
  },
};

let stopping = false;
process.on("SIGTERM", () => (stopping = true));
console.log("[worker] started");

while (!stopping) {
  const job = await jobs.claim(sql, "cpu");
  if (!job) {
    await Bun.sleep(2000);
    continue;
  }
  const t0 = performance.now();
  try {
    const h = handlers[job.kind];
    if (!h) throw new Error(`unknown job kind ${job.kind}`);
    if (!job.householdId) throw new Error(`job ${job.kind} #${job.id} names no household`);
    await withCtx(sql, { householdId: job.householdId, worker: true }, (tx) => h(tx, job));
    await jobs.complete(sql, job.id);
    console.log(`[worker] ${job.kind} #${job.id} ok ${Math.round(performance.now() - t0)}ms`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    await jobs.fail(sql, job.id, msg);
  }
}
await sql.end();
