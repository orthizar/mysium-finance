import { connect, jobs, migrate } from "@finance/core";
import { categoriseHousehold, enqueueCategorise, householdOfJob, seedCategories, type CategorisePayload } from "./categorise-job";
import { parseFile } from "./parse-job";

const sql = connect();
await migrate(sql);
await seedCategories(sql);

const handlers: Record<string, (p: any) => Promise<void>> = {
  parse: async (p: { fileId: string }) => {
    await parseFile(sql, p.fileId);
    const [f] = await sql`select household_id from files where id = ${p.fileId}`;
    // One pending categorise per household is enough: it covers every file parsed before it runs.
    if (f) await enqueueCategorise(sql, f.household_id as string);
  },
  categorise: async (p: CategorisePayload) => {
    const r = await categoriseHousehold(sql, await householdOfJob(sql, p));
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
    await h(job.payload);
    await jobs.complete(sql, job.id);
    console.log(`[worker] ${job.kind} #${job.id} ok ${Math.round(performance.now() - t0)}ms`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[worker] ${job.kind} #${job.id} failed: ${msg}`);
    await jobs.fail(sql, job.id, msg);
  }
}
await sql.end();
