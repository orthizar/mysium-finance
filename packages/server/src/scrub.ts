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

/** What a run found. It is kept in the payload of its job: hashes and counts, no household. */
export interface ScrubReport {
  finishedAt: string;
  /** Blobs no household has a file with, older than a day: found, and of those deleted. */
  orphans: number;
  orphansDeleted: number;
  /** True when the database names none of the stored blobs, so none was deleted. */
  orphansHeld: boolean;
  /** Hashes of files rows without a blob, and of blobs whose bytes no longer match their name. */
  missing: string[];
  corrupt: string[];
  /** Blobs that could not be checked (the store or the lookup failed). */
  errors: number;
}

/**
 * Compare the store with the files of all households (RFC 0003). Deletes only orphans older than a
 * day, each under its hash's lock after asking again; a missing or corrupt blob is reported, never
 * repaired or removed. A failure to list the store or the database ends the run before anything.
 */
export async function scrub(pool: Sql, store: BlobStore = blobs(), { now = Date.now(), sample = SAMPLE, recheck = [] as string[] } = {}): Promise<ScrubReport> {
  const stored = new Map<string, Date | undefined>();
  for await (const b of store.list()) stored.set(b.sha256, b.modified);
  // Listed first, asked second: a file uploaded in between has its row, and is looked at again below.
  const referenced = new Set(await systemTx(pool, async (tx) => (await tx`select blob_hashes() as sha256`).map((r) => r.sha256 as string)));

  const report: ScrubReport = { finishedAt: "", orphans: 0, orphansDeleted: 0, orphansHeld: false, missing: [], corrupt: [], errors: 0 };
  const failed = (sha256: string, e: unknown) => {
    report.errors++;
    console.error(`[scrub] ${sha256}: ${e instanceof Error ? e.message : e}`);
  };

  const orphans = [...stored].filter(([sha256, modified]) => !referenced.has(sha256) && modified && now - modified.getTime() > ORPHAN_AGE);
  report.orphans = orphans.length;
  // A store none of whose blobs the database knows is more likely the wrong database or bucket than rubbish.
  report.orphansHeld = orphans.length > 0 && ![...stored.keys()].some((s) => referenced.has(s));
  for (const [sha256] of report.orphansHeld ? [] : orphans) {
    try {
      const deleted = await withBlobLock(pool, sha256, async (used) => {
        if (used) return false;
        await store.delete({ sha256 });
        return true;
      });
      if (deleted === true) report.orphansDeleted++;
    } catch (e) {
      failed(sha256, e);
    }
  }

  for (const sha256 of referenced) {
    if (stored.has(sha256)) continue;
    try {
      // Under the lock, so a deletion in progress is not reported.
      if ((await withBlobLock(pool, sha256, async (used) => used && !(await store.has({ sha256 })))) === true) report.missing.push(sha256);
    } catch (e) {
      failed(sha256, e);
    }
  }

  // A random sample, and whatever was corrupt last time, so that a finding stays until it is fixed.
  const present = [...referenced].filter((s) => stored.has(s));
  for (let i = 0; i < Math.min(sample, present.length); i++) {
    const j = i + Math.floor(Math.random() * (present.length - i));
    [present[i], present[j]] = [present[j]!, present[i]!];
  }
  for (const sha256 of new Set([...present.slice(0, sample), ...recheck.filter((s) => referenced.has(s) && stored.has(s))])) {
    try {
      if (sha256Of(await store.get({ sha256 })) !== sha256) report.corrupt.push(sha256);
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
  const report = await scrub(pool, store, { recheck: (await lastReport(pool))?.corrupt });
  await pool`update jobs set payload = ${pool.json({ report } as never)} where id = ${jobId}`;
  console.log(`[scrub] ${report.orphansDeleted}/${report.orphans} orphans deleted${report.orphansHeld ? " (held: the database names none of the stored blobs)" : ""}, ${report.missing.length} missing, ${report.corrupt.length} corrupt, ${report.errors} errors`);
  return report;
}

/**
 * The last run as one caller of /v1/status may see it: missing and corrupt originals only as the ids
 * of files they can see. The orphan counts belong to no household. Null before the first run.
 */
export async function storageReport(sql: Scoped, d: Db, ctx: Ctx) {
  const r = await lastReport(sql);
  if (!r) return null;
  const idsOf = async (hashes: string[]) =>
    hashes.length ? (await d.select({ id: files.id }).from(files).where(and(inArray(files.sha256, hashes), visible(files, ctx)))).map((f) => f.id) : [];
  return { checkedAt: r.finishedAt, orphans: r.orphans, orphansDeleted: r.orphansDeleted, orphansHeld: r.orphansHeld, errors: r.errors, missing: await idsOf(r.missing), corrupt: await idsOf(r.corrupt) };
}
