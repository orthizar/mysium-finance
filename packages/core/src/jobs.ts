import type { Runner, Sql } from "./db";

export interface Job<P = Record<string, unknown>> {
  id: number;
  kind: string;
  payload: P;
  attempts: number;
  /** The household the job acts for (the worker runs it in that household's context); null for a system-wide job. */
  householdId: string | null;
}

export async function enqueue(sql: Runner, kind: string, payload: object, requires: "cpu" | "llm" = "cpu", householdId: string | null = null) {
  await sql`insert into jobs (kind, payload, requires, household_id) values (${kind}, ${sql.json(payload as never)}, ${requires}, ${householdId})`;
}

const LEASE = "10 minutes";

/** Claim one due job, returning lapsed leases to the queue first. */
export async function claim(sql: Sql, requires: "cpu" | "llm"): Promise<Job | undefined> {
  await sql`update jobs set status = 'queued', lease_until = null
            where status = 'running' and lease_until < now()`;
  const [job] = await sql<Job[]>`
    update jobs set status = 'running', attempts = attempts + 1,
      lease_until = now() + ${LEASE}::interval, updated_at = now()
    where id = (select id from jobs where status = 'queued' and requires = ${requires} and run_after <= now()
                order by id for update skip locked limit 1)
    returning id, kind, payload, attempts, household_id as "householdId"`;
  return job;
}

/**
 * Claim one due `llm` job of the kinds this worker can run, for a household that opted in (RFC
 * 0006). Every other `llm` job stays queued, untouched.
 */
export async function claimLlm(sql: Sql, kinds: string[]): Promise<Job | undefined> {
  await sql`update jobs set status = 'queued', lease_until = null
            where status = 'running' and lease_until < now()`;
  const [job] = await sql<Job[]>`
    update jobs set status = 'running', attempts = attempts + 1,
      lease_until = now() + ${LEASE}::interval, updated_at = now()
    where id = (select id from jobs where status = 'queued' and requires = 'llm' and run_after <= now()
                and kind in ${sql(kinds)} and household_llm_enabled(household_id)
                order by id for update skip locked limit 1)
    returning id, kind, payload, attempts, household_id as "householdId"`;
  return job;
}

export async function complete(sql: Sql, id: number) {
  await sql`update jobs set status = 'done', lease_until = null, error = null, updated_at = now() where id = ${id}`;
}

/** Fail an attempt; retried with backoff until max_attempts. `spend: false` re-queues for free. */
export async function fail(sql: Sql, id: number, error: string, spend = true) {
  await sql`update jobs set
      attempts = attempts - ${spend ? 0 : 1},
      status = case when ${spend} and attempts >= max_attempts then 'failed' else 'queued' end,
      run_after = now() + (least(attempts, 6) * interval '30 seconds'),
      lease_until = null, error = ${error}, updated_at = now()
    where id = ${id}`;
}
