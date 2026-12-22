import { BlobNotFoundError, orm, schema, sha256Of, type BlobStore, type Db, type Scoped, type Sql } from "@finance/core";
import { systemTx, withBlobLock } from "./blob-gc";
import { visible, type Ctx } from "./scope";
import { blobs } from "./store";

const { and, inArray } = orm;
const { files } = schema;

/** An unreferenced blob younger than this is left alone. */
const ORPHAN_AGE = 24 * 3_600_000;
/** Blobs read back and hashed per run. */
const SAMPLE = 50;
/** Days between runs. */
const EVERY_DAYS = 7;

/** What a run found, over the whole instance. It is kept in the payload of its job: hashes and a count, no household. */
export interface ScrubReport {
  finishedAt: string;
  /** Blobs older than a day that no household of this database has a file with. Counted, never deleted. */
  orphans: number;
  /** Hashes of files rows without a blob, and of blobs whose bytes no longer match their name. */
  missing: string[];
  corrupt: string[];
  /** Hashes that could not be checked (the store or the lookup failed). */
  unchecked: string[];
}

/**
 * Compare the store with the files of all households (RFC 0003). It only reports: a blob this database
 * does not name may belong to another instance sharing the bucket, or to an upload made after the
 * backup this database was restored from, so the scrub never deletes, repairs or overwrites one.
 */
export async function scrub(pool: Sql, store: BlobStore = blobs(), { now = Date.now(), sample = SAMPLE, recheck = [] as string[] } = {}): Promise<ScrubReport> {
  const stored = new Map<string, Date | undefined>();
  for await (const b of store.list()) stored.set(b.sha256, b.modified);
  // Listed first, asked second: a file uploaded in between has its row, and is looked at again below.
  const referenced = new Set(await systemTx(pool, async (tx) => (await tx`select blob_hashes() as sha256`).map((r) => r.sha256 as string)));

  const report: ScrubReport = { finishedAt: "", orphans: 0, missing: [], corrupt: [], unchecked: [] };
  const failed = (sha256: string, e: unknown) => {
    report.unchecked.push(sha256);
    console.error(`[scrub] ${sha256}: ${e instanceof Error ? e.message : e}`);
  };

  for (const [sha256, modified] of stored) {
    if (referenced.has(sha256) || !modified || now - modified.getTime() <= ORPHAN_AGE) continue;
    report.orphans++;
    console.log(`[scrub] orphan ${sha256}`); // for the operator to check and remove by hand
  }

  for (const sha256 of referenced) {
    if (stored.has(sha256)) continue;
    try {
      // Under the lock, so a deletion in progress is not reported.
      if ((await withBlobLock(pool, sha256, async (used) => used && !(await store.has({ sha256 })))) === true) {
        report.missing.push(sha256);
        console.error(`[scrub] missing ${sha256}`);
      }
    } catch (e) {
      failed(sha256, e);
    }
  }

  // A random sample, and whatever `recheck` names, so that a finding stays until it is fixed.
  const present = [...referenced].filter((s) => stored.has(s));
  for (let i = 0; i < Math.min(sample, present.length); i++) {
    const j = i + Math.floor(Math.random() * (present.length - i));
    [present[i], present[j]] = [present[j]!, present[i]!];
  }
  for (const sha256 of new Set([...present.slice(0, sample), ...recheck.filter((s) => referenced.has(s) && stored.has(s))])) {
    try {
      if (sha256Of(await store.get({ sha256 })) !== sha256) {
        report.corrupt.push(sha256);
        console.error(`[scrub] corrupt ${sha256}`);
      }
    } catch (e) {
      if (!(e instanceof BlobNotFoundError)) failed(sha256, e); // deleted meanwhile, or missing next run
    }
  }
  report.finishedAt = new Date(now).toISOString();
  return report;
}

/** The report of the last finished run. */
async function lastReport(sql: Scoped | Sql): Promise<ScrubReport | undefined> {
  const [r] = await sql`select payload -> 'report' as report from jobs where kind = 'scrub' and household_id is null and status = 'done' order by id desc limit 1`;
  return (r?.report as ScrubReport | null) ?? undefined;
}

/** Queue a run unless one is waiting or was queued within the last week. */
export async function enqueueScrubIfDue(pool: Sql): Promise<void> {
  await pool.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('scrub-schedule', 0))`;
    await tx`insert into jobs (kind, payload, requires)
      select 'scrub', '{}'::jsonb, 'cpu'
      where not exists (select 1 from jobs where kind = 'scrub' and (status in ('queued', 'running') or created_at > now() - make_interval(days => ${EVERY_DAYS})))`;
  });
}

/** What the worker does with a scrub job. */
export async function runScrubJob(pool: Sql, jobId: number, store: BlobStore = blobs()): Promise<ScrubReport> {
  const last = await lastReport(pool);
  // What was corrupt or could not be read last time is read again.
  const report = await scrub(pool, store, { recheck: [...(last?.corrupt ?? []), ...(last?.unchecked ?? [])] });
  await pool`update jobs set payload = ${pool.json({ report } as never)} where id = ${jobId}`;
  console.log(`[scrub] ${report.orphans} orphans, ${report.missing.length} missing, ${report.corrupt.length} corrupt, ${report.unchecked.length} unchecked`);
  return report;
}

/**
 * The last run as a household admin may see it (/v1/status): only findings about documents the caller
 * can see, by id and name. Nothing instance-wide: the orphan count, and any total of findings, would
 * tell one household about what others store; the operator has those in the worker's log.
 * Undefined for a member who is not an admin, null before the first run.
 */
export async function storageReport(sql: Scoped, d: Db, ctx: Ctx) {
  const [me] = await sql`select role from list_household_members() where user_id = ${ctx.userId}`;
  if (me?.role !== "admin") return undefined;
  const r = await lastReport(sql);
  if (!r) return null;
  const documents = async (hashes: string[] = []) =>
    hashes.length ? d.select({ id: files.id, name: files.name }).from(files).where(and(inArray(files.sha256, hashes), visible(files, ctx))).orderBy(files.name) : [];
  return { checkedAt: r.finishedAt, missing: await documents(r.missing), corrupt: await documents(r.corrupt), unchecked: await documents(r.unchecked) };
}
