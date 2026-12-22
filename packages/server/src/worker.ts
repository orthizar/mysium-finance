import { cryptoSetting, jobs, krakenSource } from "@finance/core";
import { categoriseHousehold, enqueueCategorise, householdOfJob, type CategorisePayload } from "./categorise-job";
import { openDatabase } from "./database";
import { parseFile } from "./parse-job";
import { refreshCryptoPrices } from "./prices-job";
import { workerRun, type Run } from "./scope";
import { blobs } from "./store";

blobs(); // a misconfigured store stops the start, not the first job
const crypto = cryptoSetting(); // so does a misspelled price source
const sql = await openDatabase();

/**
 * A job acts for one household (worker flag, no person), so it sees that household's rows, private
 * ones included, and nobody else's. It gets a `run` that opens a short transaction in that context:
 * reading, heavy work (OCR, parsing, training: no connection held) and writing are separate runs.
 */
const handlers: Record<string, (run: Run, job: jobs.Job<any>) => Promise<void>> = {
  parse: async (run, job) => {
    await parseFile(run, job.payload.fileId);
    // One pending categorise per household is enough: it covers every file parsed before it runs.
    await run(async (tx) => {
      const [f] = await tx`select household_id from files where id = ${job.payload.fileId}`;
      if (f) await enqueueCategorise(tx, f.household_id as string);
    });
  },
  categorise: async (run, job) => {
    const r = await categoriseHousehold(run, householdOfJob({ householdId: job.householdId, payload: job.payload as CategorisePayload }));
    console.log(`[worker] categorised ${r.labelled}/${r.total}; holdout ${r.applied}/${r.holdout} applied, precision ${r.precision?.toFixed(3) ?? "n/a"}`);
  },
};

let stopping = false;
process.on("SIGTERM", () => (stopping = true));
console.log("[worker] started");

// Beside the job loop, so a long OCR job does not delay prices. Off unless the operator opts in.
if (crypto === "kraken") {
  const source = krakenSource();
  const tick = async () => {
    await refreshCryptoPrices(sql, source).catch((e) => console.error(`[prices] ${e instanceof Error ? e.message : String(e)}`));
    if (!stopping) setTimeout(tick, 60_000).unref();
  };
  void tick();
}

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
    await h(workerRun(sql, job.householdId), job);
    await jobs.complete(sql, job.id);
    console.log(`[worker] ${job.kind} #${job.id} ok ${Math.round(performance.now() - t0)}ms`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    await jobs.fail(sql, job.id, msg);
  }
}
await sql.end();
