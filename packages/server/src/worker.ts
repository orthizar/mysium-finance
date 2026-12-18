import { connect, jobs, migrate } from "@finance/core";
import { categoriseOwner, seedCategories } from "./categorise-job";
import { parseFile } from "./parse-job";

const sql = connect();
await migrate(sql);
await seedCategories(sql);

const handlers: Record<string, (p: any) => Promise<void>> = {
  parse: async (p: { fileId: string }) => {
    await parseFile(sql, p.fileId);
    const [f] = await sql`select owner, household_id from files where id = ${p.fileId}`;
    // One pending categorise per owner is enough: it covers every file parsed before it runs.
    if (f) await sql`insert into jobs (kind, payload, household_id) select 'categorise', ${sql.json({ owner: f.owner })}, ${f.household_id}::uuid
                     where not exists (select 1 from jobs where kind = 'categorise' and status = 'queued' and payload->>'owner' = ${f.owner})`;
  },
  categorise: async (p: { owner: string }) => {
    const r = await categoriseOwner(sql, p.owner);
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
