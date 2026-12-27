import { categorySuggestionsOn, cryptoSetting, db, frankfurterSource, fxSettings, Gate, inferenceFromEnv, jobs, krakenSource } from "@finance/core";
import { removeIfUnreferenced } from "./blob-gc";
import { categoriseHousehold, enqueueCategorise, householdOfJob, type CategorisePayload } from "./categorise-job";
import { openDatabase } from "./database";
import { enqueueFxSyncIfDue, FX_JOB, runNextFxJob } from "./fx-job";
import { runLlmJob, type LlmHandler } from "./llm";
import { parseFile } from "./parse-job";
import { readReceipt } from "./receipts";
import { refreshCryptoPrices } from "./prices-job";
import { enqueueScrubIfDue, runScrubJob } from "./scrub";
import { workerRun, type Run } from "./scope";
import { settle } from "./settle";
import { suggestCategories, suggestExtraction } from "./suggest";
import { blobs } from "./store";

await blobs().check(); // a misconfigured or unusable store stops the start, not the first job
const crypto = cryptoSetting(); // so does a misspelled price source
const fx = fxSettings(); // and a misspelled rate setting
const fxSource = fx.sync ? frankfurterSource(fx) : null; // null: no request is ever made
const inference = inferenceFromEnv(); // null unless configured; a half-set configuration stops the start
const sql = await openDatabase();

/** Queue a rate sync if one is due. Never fails its caller: it is tried again within the hour. */
async function queueFxSync() {
  if (fxSource) await enqueueFxSyncIfDue(sql).catch((e) => console.error(`[worker] could not queue the rate sync: ${e instanceof Error ? e.message : e}`));
}

/**
 * A job acts for one household (worker flag, no person), so it sees that household's rows, private
 * ones included, and nobody else's. It gets a `run` that opens a short transaction in that context:
 * reading, heavy work (OCR, parsing, training: no connection held) and writing are separate runs.
 */
const handlers: Record<string, (run: Run, job: jobs.Job<any>) => Promise<void>> = {
  parse: async (run, job) => {
    await parseFile(run, job.payload.fileId, undefined, undefined, { scansOnly: !!job.payload.scansOnly, replace: job.payload.replace });
    // One pending categorise per household is enough: it covers every file parsed before it runs.
    await run(async (tx) => {
      const [f] = await tx`select household_id from files where id = ${job.payload.fileId}`;
      if (f) await enqueueCategorise(tx, f.household_id as string);
    });
    await queueFxSync(); // an import may need older rates
  },
  // The original of a deleted file. Queued with the deletion, so it only runs once that has committed.
  "blob-delete": async (_run, job) => {
    if ((await removeIfUnreferenced(sql, job.payload.sha256)) === "busy") throw new Error("an upload of the same bytes is in flight");
  },
  // RFC 0010: match phone events and statement lines again (queued by migration 026 for confirmations).
  settle: async (run, job) => {
    await run((sql) => db(sql).transaction((tx) => settle(tx, job.householdId!)));
  },
  categorise: async (run, job) => {
    const r = await categoriseHousehold(run, householdOfJob({ householdId: job.householdId, payload: job.payload as CategorisePayload }));
    console.log(`[worker] categorised ${r.labelled}/${r.total}; holdout ${r.applied}/${r.holdout} applied, precision ${r.precision?.toFixed(3) ?? "n/a"}`);
  },
};

/** Jobs that need a model (`jobs.requires = 'llm'`). Category suggestions are off until measured. */
const llmHandlers: Record<string, LlmHandler> = {
  receipt: readReceipt,
  "suggest-categories": suggestCategories(categorySuggestionsOn()),
  extract: suggestExtraction(),
};

let stopping = false;
const abort = new AbortController(); // ends a request to the rate source that is under way
process.on("SIGTERM", () => {
  stopping = true;
  abort.abort();
});
console.log(`[worker] started${inference ? `, inference: ${inference.id}` : ""}`);

/** Its own loop, so a slow or absent provider never holds up parsing. */
async function llmLoop() {
  if (!inference) return;
  const gate = new Gate((signal) => inference.available(signal));
  while (!stopping) {
    const ran = await runLlmJob(sql, inference, gate, llmHandlers).catch((e) => {
      console.error(`[worker] llm queue: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    });
    if (!ran) await Bun.sleep(2000);
  }
}
const llm = llmLoop();

/** Its own loop too: the rate source can take a while, and parsing must not wait for it. */
async function fxLoop() {
  while (!stopping) {
    const ran = await runNextFxJob(sql, fxSource, abort.signal).catch((e) => {
      console.error(`[worker] rate sync: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    });
    if (!ran) await Bun.sleep(2000);
  }
}
const rates = fxLoop();

let scrubChecked = 0;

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
  if (Date.now() - scrubChecked > 3_600_000) {
    scrubChecked = Date.now();
    await enqueueScrubIfDue(sql).catch((e) => console.error(`[worker] could not queue the scrub: ${e instanceof Error ? e.message : e}`));
    await queueFxSync();
  }
  const job = await jobs.claim(sql, "cpu", { except: [FX_JOB] });
  if (!job) {
    await Bun.sleep(2000);
    continue;
  }
  const t0 = performance.now();
  try {
    if (job.kind === "scrub") {
      // A job of no household: it compares the whole store with the hashes of all files.
      await runScrubJob(sql, job.id);
    } else {
      const h = handlers[job.kind];
      if (!h) throw new Error(`unknown job kind ${job.kind}`);
      if (!job.householdId) throw new Error(`job ${job.kind} #${job.id} names no household`);
      await h(workerRun(sql, job.householdId), job);
    }
    await jobs.complete(sql, job.id);
    console.log(`[worker] ${job.kind} #${job.id} ok ${Math.round(performance.now() - t0)}ms`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    await jobs.fail(sql, job.id, msg);
  }
}
await llm;
await rates;
await sql.end();
