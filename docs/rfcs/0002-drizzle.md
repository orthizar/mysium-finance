# RFC 0002: Drizzle for schema and queries

- Status: Accepted (2026-12-17)
- Milestone: 0.3 Foundations
- Depends on: 0001 (the policies it declares). Lands in the same refactor, table by table.

## Summary

Adopt Drizzle ORM on the existing postgres.js driver. The schema, including RLS policies, lives
in TypeScript in `packages/core/src/db/schema.ts`. Money columns use `bigint({ mode: 'bigint' })`.
Migrations stay append-only `NNN_name.sql` files run by today's runner under its advisory lock:
`drizzle-kit generate` writes the SQL, a script renames it to the next number. 001–006 (everything that existed when step 1 landed) are the
baseline and are never regenerated.

## Motivation

- Every query today is a tagged template returning `any`-shaped rows (`Number(r.amount)`,
  `as string` casts in `backend.ts`). Column renames in 0001 touch ~80 queries; types catch the
  ones we miss.
- 0001 needs a policy on every data table. Declared next to the table, a new table without a
  policy is visible in review and in the snapshot diff.
- postgres.js returns `int8` as a string today; amounts are parsed ad hoc. A typed `bigint` mode
  makes the Rappen rule mechanical.

## Design

### Packages

`drizzle-orm` (runtime, in `@finance/core`) and `drizzle-kit` (dev only), pinned to exact
versions like every other dependency. Target the v1 line (one folder per migration with
`migration.sql` + `snapshot.json`, no `_journal.json`), not 0.x.

### Client

```ts
// packages/core/src/db/index.ts
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
export type Db = PostgresJsDatabase;
export const db = (sql: Sql): Db => drizzle({ client: sql });
```

Erratum (found while building it): in Drizzle v1 the `schema` option of `drizzle()` expects
relations, and the query builder needs neither, so the client is `drizzle({ client })`. Wrapping
the pool leaves raw postgres.js result types unchanged (`Date` objects, `int8` as string), so
converted and raw queries coexist. The server takes the operators (`eq`, `and`, `sql`, ...) through
`orm` re-exported from `@finance/core`, so `packages/server` has no direct dependency on drizzle-orm.

The `Sql` from `connect()` stays the single pool. Raw postgres.js remains allowed for the job
queue (`FOR UPDATE SKIP LOCKED` claim) and the migration runner.

### Schema conventions

```ts
import { sql } from "drizzle-orm";
import { bigint, pgPolicy, pgRole, pgTable, text, uuid, date } from "drizzle-orm/pg-core";

export const financeApp = pgRole("finance_app").existing();   // created by ops, not by migrations
const inHousehold = sql`household_id = app_household()`;
const visible = sql`${inHousehold} and (private_to is null or private_to = app_user())`;

export const transactions = pgTable.withRLS("transactions", {
  id: uuid().primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id),
  privateTo: uuid("private_to").references(() => users.id),
  amount: bigint({ mode: "bigint" }).notNull(),        // Rappen
  bookingDate: date("booking_date", { mode: "string" }).notNull(),
  // …
}, () => [pgPolicy("household", { for: "all", to: financeApp, using: visible, withCheck: visible })]);
```

- Money: always `bigint({ mode: "bigint" })`. A lint rule (`scripts/lint-schema.ts`, run by
  `bun run test`) fails on any `bigint({ mode: "number" })`, `real`, `doublePrecision` or
  `numeric` in a column whose name is in the money list (`amount`, `opening`, `closing`, `gross`,
  `total`, `value`, `target`, `saved`, `monthly_limit`, …). Units and prices stay `numeric`.
- JSON: Hono responses use a `json()` helper that serialises `bigint` as a decimal string, the
  format the web already parses (`summary/monthly` returns strings today). Parsers keep
  `number` Rappen internally (safe up to 2^53 Rappen); conversion happens once at insert.
- Every table defined with `pgTable.withRLS` gets at least one policy; a unit test walks the
  exported tables and fails on a data table without one (allow-list: `jobs`,
  `schema_migrations`, `users`, `households`).

### Household context helper

```ts
// packages/core/src/db/context.ts
export async function withCtx<T>(d: Db, ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return d.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.household_id', ${ctx.householdId}, true),
                                set_config('app.user_id', ${ctx.userId ?? ""}, true),
                                set_config('app.worker', ${ctx.worker ? "on" : ""}, true)`);
    return fn(tx);
  });
}
```

Route handlers receive `tx` only, never `db`; a type-level brand (`Tx` is not assignable from
`Db`) keeps unscoped access out of routes. `sql.raw` and `tx.execute(sql.raw(...))` are banned
outside `db/migrate.ts` by a grep in `pr-checks.yml` (no checkout of dependencies needed).

### Migrations

| Step | Who | Result |
|---|---|---|
| Edit `schema.ts` | developer | |
| `bun run db:generate <name>` | script | `migrations/NNN_name.sql` + updated `db/schema.snapshot.json` |
| Hand edits (backfills, functions, roles, grants) | developer | appended to the same file, or `--custom` |
| Review | PR | `pr-checks.yml` add-only rule still applies |

`scripts/db-generate.ts`: copy `db/schema.snapshot.json` into a temp `out` dir as the previous
migration, run `drizzle-kit generate --name <name>` against it, move the new `migration.sql` to
`migrations/<next NNN>_<name>.sql`, replace `schema.snapshot.json`, delete the temp dir. drizzle
-kit needs the last snapshot to diff, so that one file (drizzle-kit's latest
`snapshot.json`, nothing else) is committed; the per-migration folders
and any journal are not. Drizzle's own migrator is not used; `migrate()` and its
`schema_migrations` table and lock stay.

**Baseline.** `schema.ts` is first written to match 001–006 exactly. `db:generate --baseline`
produces the initial snapshot and discards its SQL. A CI job, run only when `packages/core/src/
db/**` changes (including the drizzle schema and `db/schema.snapshot.json`), applies all migrations to a fresh Postgres service and runs `drizzle-kit check`
plus a `pull`-and-diff against `schema.ts`; any drift fails. Policies, functions and roles that
drizzle-kit does not model (`app_household()`, security-definer functions) live in hand-written
migrations.

## Alternatives rejected

- **Kysely.** Good typed query builder, but no schema or policy declarations; policies would
  live only in SQL and drift unseen.
- **Raw postgres.js (today).** No types, manual owner filters, no snapshot to review.
- **Prisma.** Separate engine, weaker raw-SQL ergonomics for `SKIP LOCKED`, RLS needs
  extensions.
- **Drizzle's migrator and timestamped folders.** Replaces the advisory-lock runner, breaks the
  NNN add-only rule and the release notes that reference migration names.
- **`bigint({ mode: "number" })`.** Silent precision loss above 2^53; the AGENTS.md money rule
  is stricter.

## Security & privacy

Policies in code make a table without RLS a reviewable diff. Parameterised `set_config` only.
No new network access; drizzle-kit runs only in development and CI.

## Migration/rollout

1. Add Drizzle, `schema.ts` mirroring 001–006, baseline snapshot, CI drift job. **Done** (#76).
2. Convert queries module by module (`ingest`, `parse-job`, `tokens`, `money`, `backend`). **Done** for
   the queries (#88, #89, #90); the raw SQL left is the job queue, the migration runner, the worker's
   enqueue and the `/health` ping. **Not done:** the RFC 0001 column changes, which this step
   was to go together with (#2, #3, #4),
   together with the 0001 column changes. Each step keeps the tests green.
3. Remove the `owner` filters once all routes go through `withCtx`.

## Decisions

Accepted by the maintainer; each is reflected in the Design above.

- **Commit drizzle-kit's latest `snapshot.json`**: one file, `db/schema.snapshot.json`, replaced
  by every `db:generate`. No journal and no per-migration folders are committed.
- **`drizzle-kit check` runs in CI only on changes under `db/**`** (and the drizzle schema and
  snapshot files), not on every core change.
- **Drizzle v1**, not 0.x. The rename script reads the v1 layout only.
