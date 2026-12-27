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

/** Claim one due job, of `only` these kinds or of any `except` those, returning lapsed leases to the queue first. */
export async function claim(sql: Sql, requires: "cpu" | "llm", { only, except }: { only?: string[]; except?: string[] } = {}): Promise<Job | undefined> {
  await sql`update jobs set status = 'queued', lease_until = null
            where status = 'running' and lease_until < now()`;
  const [job] = await sql<Job[]>`
    update jobs set status = 'running', attempts = attempts + 1,
      lease_until = now() + ${LEASE}::interval, updated_at = now()
    where id = (select id from jobs where status = 'queued' and requires = ${requires} and run_after <= now()
                ${only ? sql`and kind in ${sql(only)}` : sql``} ${except ? sql`and kind not in ${sql(except)}` : sql``}
                order by id for update skip locked limit 1)
    returning id, kind, payload, attempts, household_id as "householdId"`;
  return job;
}

/**
 * Claim one due `llm` job of the kinds this worker can run, the longest waiting first. Its payload
 * names the document (`fileId`), and it is claimed only if that document may go to a model (RFC
 * 0006, `llm_file_allowed`). Every other `llm` job stays queued, untouched.
 */
export async function claimLlm(sql: Sql, kinds: string[]): Promise<Job | undefined> {
  await sql`update jobs set status = 'queued', lease_until = null
            where status = 'running' and lease_until < now()`;
  const [job] = await sql<Job[]>`
    update jobs set status = 'running', attempts = attempts + 1,
      lease_until = now() + ${LEASE}::interval, updated_at = now()
    where id = (select id from jobs where status = 'queued' and requires = 'llm' and run_after <= now()
                and kind in ${sql(kinds)}
                and llm_file_allowed(household_id, case when pg_input_is_valid(payload->>'fileId', 'uuid') then (payload->>'fileId')::uuid end)
                order by run_after, id for update skip locked limit 1)
    returning id, kind, payload, attempts, household_id as "householdId"`;
  return job;
}

export async function complete(sql: Sql, id: number) {
  await sql`update jobs set status = 'done', lease_until = null, error = null, updated_at = now() where id = ${id}`;
}

/**
 * Fail an attempt; retried with backoff until max_attempts. `spend: false` re-queues for free.
 * `busy` (the provider is rate limiting or overloaded) is free too, and the wait doubles with every
 * such answer in a row: 30 seconds up to four hours.
 */
export async function fail(sql: Sql, id: number, error: string, spend: boolean | "busy" = true) {
  const busy = spend === "busy";
  const counts = spend === true;
  await sql`update jobs set
      attempts = attempts - ${counts ? 0 : 1},
      status = case when ${counts} and attempts >= max_attempts then 'failed' else 'queued' end,
      busy_count = case when ${busy} then busy_count + 1 else 0 end,
      run_after = now() + case when ${busy}
        then least(interval '30 seconds' * power(2, least(busy_count, 10)), interval '4 hours')
        else least(attempts, 6) * interval '30 seconds' end,
      lease_until = null, error = ${error}, updated_at = now()
    where id = ${id}`;
}
