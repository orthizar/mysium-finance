# RFC 0001: Households, stable OIDC subject and row-level security

- Status: Accepted (2026-12-17). Implemented: stages 1 (`007`), 2 (`008`) and 3 (`009`); stage 4 (the sharing UI) is open.
- Milestone: 0.3 Foundations
- Depends on: none. 0002 (Drizzle) declares the policies below in TypeScript.

## Summary

Replace the `owner text` column (the IdP's `preferred_username`) with real identities and shared
ownership: `users` keyed by `(oidc_issuer, oidc_subject)`, `households` that own all data, and
`memberships` that join them. Accounts are shared with the household or private to one member.
Postgres row-level security (RLS) on every data table is a second wall behind the application's
own filters. The app connects as a role that cannot bypass RLS and sets the household per
transaction.

## Motivation

- `preferred_username` is mutable and can be reassigned by the IdP; the OIDC spec only
  guarantees `iss` + `sub` to be stable. Today a renamed user loses their data and a new user
  with an old name inherits it (`packages/web/src/auth.ts`, `x-finance-user` header).
- Couples and families share accounts but keep some private; today each person is an island.
- Every query filters `where owner = ${owner}` by hand (32 places in `routes/money.ts` alone).
  One missed filter leaks another user's finances. RLS makes a missed filter return nothing.
- The database user in `compose.yaml` is the `POSTGRES_USER` superuser, which bypasses RLS.

## Design

### Tables (migration `007_households.sql`; `008` adds `categories.household_id` and `fees.private_to`)

```sql
create table users (
  id uuid primary key default gen_random_uuid(),
  oidc_issuer text,                 -- null only for rows migrated from `owner`, until claimed
  oidc_subject text,
  username text not null,           -- last seen preferred_username; display only, never a key
  display_name text, created_at timestamptz not null default now(), last_seen_at timestamptz,
  unique (oidc_issuer, oidc_subject));
create table households (id uuid primary key default gen_random_uuid(), name text not null,
  created_at timestamptz not null default now());
create table memberships (
  household_id uuid not null references households(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('admin', 'member')),
  primary key (household_id, user_id));
```

Every data table gets `household_id uuid not null references households(id)`: `files`,
`accounts`, `statements`, `transactions`, `trades`, `holdings`, `rules`, `budgets`, `goals`,
`reimbursements`, `settings`, `ingest_tokens`; `parses` gets it too (today it is reached only
through `files`). Unique keys move from `owner` to `household_id`: `files (household_id,
sha256)`, `accounts (household_id, number)`, `transactions/trades (household_id, dedupe_key)`,
`holdings (household_id, as_of, isin)`, `rules (household_id, field, pattern)`.

Privacy is one nullable column, `private_to uuid references users(id)`, on `accounts`, `files`,
`statements`, `transactions`, `trades` and `holdings`. Null means shared with the household.
`parse-job.ts` copies it from the account (or the file, for evidence) when it writes rows; making
an account private or shared updates its rows in the same transaction. Denormalising avoids a
join inside every policy. `settings` gets `user_id uuid null` (null = household setting, e.g.
`own_names`; set = personal, e.g. UI preferences). `categories.owner` becomes `household_id
uuid null` (null = the HABE preset). `ingest_tokens` gets `user_id` and `household_id`: a token
uploads into one household as one person. `jobs` gets `household_id uuid null`.

### Policies

Two transaction-local settings, read through helper functions that return null when unset:

```sql
create function app_household() returns uuid language sql stable as
  $$ select nullif(current_setting('app.household_id', true), '')::uuid $$;
create function app_user() returns uuid language sql stable as
  $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
-- for each data table T:
alter table T enable row level security; alter table T force row level security;
create policy household on T for all to finance_app
  using (household_id = app_household() and (private_to is null or private_to = app_user()))
  with check (household_id = app_household() and (private_to is null or private_to = app_user()));
```

Tables without `private_to` use the first half only. An unset context matches no row: fail
closed. `memberships`/`households` allow `select` where `user_id = app_user()` so a user can
list their own households. The worker (a system role, see Decisions) sets only the household (no user) and sees shared
rows plus, through a second permissive policy `for all using (household_id = app_household() and
app_user() is null and current_setting('app.worker', true) = 'on')` (with the same `with check`),
private rows of that one household. The household condition is part of the policy: without it
the permissive policies would OR together and expose every household. `app.worker` is only set
by the worker process.

As built in `009_households_rls.sql` (docs/architecture.md has the full list): `settings` and `ingest_tokens` also hide
another member's personal rows (`user_id is null or user_id = app_user()`); the `categories` preset is
readable only inside a context and writable only by `finance_owner`; `users`, `households` and
`memberships` are select-only for the app (a user sees themself, their memberships and those households)
and every write goes through the `security definer` function `resolve_identity`; `find_ingest_token`
is the second definer function.

### Roles

| Role | Login | Owns tables | BYPASSRLS | Used by |
|---|---|---|---|---|
| `finance_owner` | yes | yes | no | `migrate()` only (`DATABASE_MIGRATE_URL`) |
| `finance_app` | yes | no | no | backend and worker (`DATABASE_URL`); DML grants only |

`FORCE ROW LEVEL SECURITY` also binds `finance_owner`, so a misconfigured app that connects as
the owner still sees nothing without context. The backend refuses to start when
`select rolbypassrls or rolsuper from pg_roles where rolname = current_user` is true.

### Context per request and per job

```ts
// packages/core/src/db/context.ts
export interface Ctx { householdId: string; userId?: string; worker?: boolean }
export function withCtx<T>(sql: Sql, ctx: Ctx, fn: (tx: TransactionSql) => Promise<T>): Promise<T>;
// inside: await tx`select set_config('app.household_id', ${ctx.householdId}, true),
//                        set_config('app.user_id', ${ctx.userId ?? ''}, true)`
```

Parameterised `set_config(..., true)` only; never `SET` or string-built SQL (`sql.raw` /
`unsafe` with context is a review blocker and a lint rule). `true` = local to the transaction,
so a pooled connection never carries a household into the next request.

- **Web → backend.** The web app sends `x-finance-iss`, `x-finance-sub` and
  `x-finance-household` (the user's single household in the 0.3 UI; the header stays so a later
  household switcher needs no API change). The backend middleware
  resolves the user by `(iss, sub)`, checks the membership (a `security definer` function owned
  by `finance_owner`, since membership lookup happens before any context exists), then runs the
  handler inside `withCtx`.
- **Ingest tokens.** `find_ingest_token(hash text) returns (token_id, user_id, household_id)` is
  a `security definer` function with `set search_path = pg_catalog, public`; the table itself is
  unreadable without context.
- **Worker.** `jobs` has no RLS (it holds ids, not finances) and claiming stays as in
  `jobs.ts`. Each handler runs in `withCtx({ householdId: job.household_id, worker: true })`.
  `categorise` payloads carry `household_id` instead of `owner`.

### Sign-in and allow-list

`auth.ts` stores `iss` and `sub` in the session; `preferred_username` stays for display and for
`FINANCE_ALLOWED_USERS`, which also accepts `sub:<subject>` entries. First sign-in creates the
user and a household named after them (admin). Admins add an existing user by username to their
household; invitation links are out of scope for 0.3. The 0.3 UI shows one household per user
(no switcher), while the data model and RLS already allow a user to belong to many.

## Migration/rollout

1. **Stage 1, `007_households.sql` (done):** create the new tables and nullable
   `household_id`/`private_to`. For each distinct `owner` across all tables, insert an unclaimed user
   (`oidc_issuer` null, `username = owner`), a household and an admin membership; backfill `household_id`.
2. **Stage 2, `008_households_scoping.sql` (done):** re-run the backfill, set `household_id not null`,
   swap unique keys; the application scopes every query by `household_id` and `private_to`
   (`scope.ts`). `owner` columns stay, unused, for one release. (This RFC first called it
   `008_households_enforce.sql` and put RLS in it; RLS got its own migration.)
   **Stage 3, `009_households_rls.sql` (done):** enable and force RLS and create the policies, the
   `security definer` functions and the `finance_app` grants; the worker runs in the job's household
   context. See docs/architecture.md, Row-level security.
3. First sign-in after upgrade: a user whose `preferred_username` equals an unclaimed row and
   whose issuer equals `OIDC_ISSUER` claims it (binds `iss`/`sub`). Claiming happens once, only
   when the issuer matches, and the row is then no longer claimable; an unclaimed row cannot be
   claimed by another issuer. No admin step is needed.
4. A later release drops `owner` (`0NN_drop_owner.sql`).
5. Operators create `finance_owner` and `finance_app` and switch `DATABASE_URL` (done, stage 3); `compose.yaml` ships an init script
   for new installs, and the upgrade notes give the two SQL statements for existing ones.

## Alternatives rejected

- **Keep `owner`, add a sharing table.** Sharing by joins on a username keeps the mutable key.
- **Schema or database per household.** Strong isolation, but migrations × N and no shared
  household; wrong scale for self-hosting.
- **Application filters only.** One forgotten `where` is a leak; RLS costs one setting per
  transaction.
- **Policy joins to `accounts` instead of `private_to`.** Correct but a subquery per row on the
  largest table.

## Security & privacy

RLS is the second wall; application filters stay. Tests run as `finance_app`: a seeded second
household must return 0 rows for every endpoint and table, and an unset context must return 0
rows. Private accounts are hidden from other members, not from database administrators.

## Decisions

Accepted by the maintainer; each is reflected in the Design above.

- **The worker sees private rows**, as a system role (`app.worker = 'on'`) that always acts for
  exactly one household per transaction: `withCtx` takes the job's `household_id`, and the
  policy above is scoped to it. Private data is therefore categorised by the normal worker job,
  not a user-scoped one. The worker never sees two households in one transaction.
- **Claiming a migrated user by username is accepted**, once, on the first sign-in after the
  upgrade, and only when the token's issuer equals `OIDC_ISSUER`. Admins do not bind subjects
  by hand.
- **One household per user in the 0.3 UI**; the data model (`memberships`) still allows many.
