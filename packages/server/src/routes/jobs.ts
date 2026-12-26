import { Hono } from "hono";
import type { Env } from "../identity";
import { problemOf } from "../job-problem";
import type { ProviderInfo } from "../llm";
import { ctxOf, lockJobs, txOf, type Ctx } from "../scope";
import { fail } from "./errors";

/** Why a waiting job has not run yet. */
export type Wait = "in_line" | "retry" | "busy" | "not_parsed" | "no_provider" | "no_vision" | "not_enabled" | "no_consent";
/** These wait for a person, not for time. */
const BLOCKED: Wait[] = ["no_provider", "no_vision", "not_enabled", "no_consent"];
/** A retry due within this is worth watching for. */
const SOON_MS = 90_000;

interface Row {
  id: number;
  kind: string;
  requires: "cpu" | "llm";
  status: "queued" | "running" | "done" | "failed";
  attempts: number;
  max_attempts: number;
  busy_count: number;
  run_after_ms: number;
  updated_ms: number;
  now_ms: number;
  error: string | null;
  file_id: string | null;
  file_name: string | null;
  allowed: boolean | null;
  parsing: boolean;
}

/**
 * The jobs a person may see. `jobs` has no row-level security (009), so this is the only scoping:
 * the household's own rows, of the kinds listed here, and a job about a document only when the
 * caller can see that file. The one system-wide job listed is an unfinished or failed rate sync
 * (RFC 0012), and only to somebody who sees money in a foreign currency; it names nothing, says no
 * time, and nobody can queue it again. A job about somebody
 * else's private document or a deleted one is left out entirely: even its kind and time are theirs.
 * Payloads are never returned. `blob-delete` is housekeeping that names no document: not listed.
 *
 * `weak` is a "read scans again" parse: it does nothing for a document with its own text, so it
 * never stands in for a full parse.
 */
const visibleJobs = (tx: ReturnType<typeof txOf>, { householdId, userId }: Ctx) => tx`
  select j.id, j.kind, j.requires, j.status, j.attempts, j.max_attempts, j.busy_count, j.run_after, j.updated_at, j.error,
         coalesce(j.payload->>'fileId', '') as subject, coalesce(j.payload->>'scansOnly', 'false') = 'true' as weak, f.id as file_id, f.name as file_name
  from jobs j
  left join files f on f.id::text = j.payload->>'fileId' and f.household_id = ${householdId} and (f.private_to is null or f.private_to = ${userId})
  where (j.household_id = ${householdId}
      and ((j.kind in ('parse', 'receipt', 'suggest-categories', 'extract') and f.id is not null) or j.kind = 'categorise'))
    or (j.household_id is null and j.kind = 'fx-sync' and j.status <> 'done'
      and (exists (select 1 from accounts a where a.household_id = ${householdId} and (a.private_to is null or a.private_to = ${userId}) and a.currency <> 'CHF')
        or exists (select 1 from transactions t where t.household_id = ${householdId} and (t.private_to is null or t.private_to = ${userId}) and t.currency <> 'CHF')))`;

export function jobRoutes(provider: ProviderInfo | null = null) {
  const app = new Hono<Env>();

  app.get("/jobs", async (c) => {
    const ctx = ctxOf(c);
    const tx = txOf(c);
    const [household] = await tx`select llm_enabled from households where id = ${ctx.householdId}`;
    // A failure that a later job of the same kind for the same document has overtaken is history.
    // Categorising follows anybody's upload, private ones included, so when it runs is somebody
    // else's business: it is listed only when it failed (to be retried), and without a time.
    const rows = (await tx`
      with mine as (${visibleJobs(tx, ctx)}),
      listed as (
        select m.*, row_number() over (partition by m.status order by m.id desc) as n
        from mine m
        where (m.kind <> 'categorise' or m.status = 'failed')
          and (m.status <> 'done' or m.updated_at > now() - interval '7 days')
          and (m.status <> 'failed' or not exists (select 1 from mine l where l.kind = m.kind and l.subject = m.subject and l.id > m.id and (not l.weak or m.weak)))
          and (m.kind <> 'fx-sync' or not exists (select 1 from jobs d where d.kind = 'fx-sync' and d.household_id is null and d.id > m.id))
      )
      select l.id::int as id, l.kind, l.requires, l.status, l.attempts, l.max_attempts, l.busy_count, l.error, l.file_id, l.file_name,
             (extract(epoch from l.run_after) * 1000)::float8 as run_after_ms,
             (extract(epoch from l.updated_at) * 1000)::float8 as updated_ms,
             (extract(epoch from now()) * 1000)::float8 as now_ms,
             case when l.status = 'queued' and l.requires = 'llm' then llm_file_allowed(${ctx.householdId}, l.file_id) end as allowed,
             exists (select 1 from jobs p where p.household_id = ${ctx.householdId} and p.kind = 'parse' and p.status in ('queued', 'running') and p.payload->>'fileId' = l.file_id::text) as parsing
      from listed l
      where l.n <= case l.status when 'done' then 20 else 100 end
      order by array_position(array['running', 'queued', 'failed', 'done'], l.status),
               case when l.status = 'queued' then l.run_after end, l.id desc`) as unknown as Row[];

    const waitOf = (r: Row): Wait => {
      if (r.requires === "llm") {
        if (!provider) return "no_provider";
        if (r.kind === "receipt" && !provider.visionModel) return "no_vision";
        if (!household?.llm_enabled) return "not_enabled";
        if (!r.allowed) return "no_consent";
        if (r.parsing) return "not_parsed";
      }
      if (r.run_after_ms <= r.now_ms) return "in_line";
      return r.busy_count > 0 ? "busy" : "retry";
    };
    let live = false;
    const jobs = rows.map((r) => {
      const waiting = r.status === "queued";
      const wait = waiting ? waitOf(r) : null;
      if (r.status === "running" || (wait && !BLOCKED.includes(wait) && r.run_after_ms - r.now_ms <= SOON_MS)) live = true;
      return {
        id: r.id,
        kind: r.kind,
        status: waiting ? "waiting" : r.status,
        wait,
        problem: r.status === "failed" || (waiting && r.attempts > 0) ? problemOf(r.error) : null,
        attempts: r.attempts,
        maxAttempts: r.max_attempts,
        nextRun: waiting && r.run_after_ms > r.now_ms ? new Date(r.run_after_ms).toISOString() : null,
        updatedAt: r.kind === "categorise" || r.kind === "fx-sync" ? null : new Date(r.updated_ms).toISOString(),
        document: r.file_id ? { id: r.file_id, name: r.file_name! } : null,
      };
    });
    return c.json({ now: new Date(rows[0]?.now_ms ?? Date.now()).toISOString(), live, jobs });
  });

  /**
   * Queue a failed job again, in its own row. Idempotent: a job that is already waiting or running,
   * or one that a newer job of the same kind and document stands in for, is left as it is.
   */
  app.post("/jobs/:id/retry", async (c) => {
    const id = c.req.param("id");
    if (!/^\d{1,15}$/.test(id)) return fail(c, "not_found");
    const ctx = ctxOf(c);
    const tx = txOf(c);
    // Two retries (of this job or of another one for the same document) take turns.
    await lockJobs(tx, ctx.householdId);
    const [job] = await tx`select status, kind from (${visibleJobs(tx, ctx)}) m where id = ${id}`;
    // The rate sync is the instance's, not this household's: the next daily run is its retry.
    if (!job || job.kind === "fx-sync") return fail(c, "not_found");
    if (job.status === "done") return fail(c, "no_change");
    if (job.status !== "failed") return c.json({ queued: false });
    const done = await tx`
      with mine as (${visibleJobs(tx, ctx)})
      update jobs j set status = 'queued', attempts = 0, busy_count = 0, run_after = now(), lease_until = null, error = null, updated_at = now()
      from mine m
      where j.id = ${id} and m.id = j.id and j.status = 'failed'
        and not exists (select 1 from mine o where o.kind = m.kind and o.subject = m.subject and o.id <> m.id and (not o.weak or m.weak) and (o.id > m.id or o.status in ('queued', 'running')))
      returning j.id`;
    return c.json({ queued: done.length > 0 });
  });

  return app;
}
