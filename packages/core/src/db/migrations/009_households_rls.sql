-- RFC 0001 stage 3: row-level security, the second wall behind the application's own filters
-- (packages/server/src/scope.ts). Run it after stopping the old backend and worker.
--
-- Roles are created by the operator, never by a migration (docs/architecture.md, Database roles):
--   finance_owner  owns every table, runs migrations (DATABASE_MIGRATE_URL); no BYPASSRLS
--   finance_app    the backend and the worker (DATABASE_URL); DML only, no DDL, no BYPASSRLS
-- When a role does not exist this migration still applies: every table gets row-level security
-- enabled and forced (so everything is denied), and the pieces that name a role are skipped with a
-- NOTICE. Create the roles, then re-run it: delete its row from schema_migrations and restart (it is
-- idempotent). Data-changing migrations after this one run as finance_owner, which FORCE binds too:
-- they must `alter table ... no force row level security` for the statements that touch rows.
--
-- Every statement is guarded, so running it twice is a no-op.

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

-- 1. The request context: two settings per transaction, null when unset (so an unset context matches no row).
create or replace function app_household() returns uuid language sql stable
  as $$ select nullif(pg_catalog.current_setting('app.household_id', true), '')::uuid $$;
create or replace function app_user() returns uuid language sql stable
  as $$ select nullif(pg_catalog.current_setting('app.user_id', true), '')::uuid $$;

-- 2. An older backend may have queued jobs since 008: the worker runs each job in its household's context.
update jobs x set household_id = f.household_id from files f where x.payload->>'fileId' = f.id::text and x.household_id is null;
update jobs x set household_id = h.id from households h where x.payload->>'owner' = h.legacy_owner and x.household_id is null;
update jobs x set household_id = (x.payload->>'householdId')::uuid
  where x.household_id is null and x.payload->>'householdId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and exists (select 1 from households h where h.id = (x.payload->>'householdId')::uuid);

-- 3. Login-time functions. They run as finance_owner (security definer) because they act before any
-- context exists; the tables themselves stay unreadable to finance_app without one. search_path is
-- pinned (pg_temp last, so a temporary table cannot shadow a real one) and every table is schema-qualified.

-- The household a user signs in to: the earliest membership.
create or replace function finance_household_of(p_user uuid) returns uuid language sql stable
  set search_path = pg_catalog, public, pg_temp
  as $$ select m.household_id from public.memberships m join public.households hh on hh.id = m.household_id
        where m.user_id = p_user order by hh.created_at, m.household_id limit 1 $$;

-- A household named after the user, the user as admin. legacy_owner is the name when no household
-- carries it yet; if one does, a suffixed unguessable one: a new user never inherits data by name.
create or replace function finance_new_household(p_user uuid, p_name text) returns void language plpgsql
  set search_path = pg_catalog, public, pg_temp
  as $$
declare h uuid;
begin
  insert into public.households (name, legacy_owner) values (p_name, p_name) on conflict (legacy_owner) do nothing returning id into h;
  if h is null then
    h := gen_random_uuid();
    insert into public.households (id, name, legacy_owner) values (h, p_name, p_name || '#' || h);
  end if;
  insert into public.memberships (household_id, user_id, role) values (h, p_user, 'admin');
end $$;

-- Resolve (and on first sight create or claim) the user and return the household to scope by.
-- The same steps as the application had in identity.ts: a known subject; else claim a migrated,
-- unclaimed user by exact username, once and only for the configured issuer; else a new user with a
-- household. A race ends in a unique violation (23505) the caller retries. household_id is null
-- when the user belongs to no household (the caller answers 401). `mismatch` says an unclaimed user of
-- that name exists but the token's issuer is not the configured one (the caller logs a warning).
create or replace function resolve_identity(p_iss text, p_sub text, p_username text, p_name text, p_issuer text)
  returns table (user_id uuid, household_id uuid, mismatch boolean) language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
declare
  u uuid;
  mm boolean := false;
  same_iss boolean := p_issuer is not null and p_iss is not null and regexp_replace(p_iss, '/$', '') = regexp_replace(p_issuer, '/$', '');
begin
  if p_username is null or p_username = '' then raise exception 'username required'; end if;
  if p_iss is null or p_sub is null then
    -- Legacy header: the user row with that username, created unbound if there is none. Concurrent
    -- first requests of one username (nothing unique to conflict on) are serialised.
    perform pg_advisory_xact_lock(hashtextextended('identity|' || p_username, 0));
    select id into u from public.users where normalize(username, nfc) = p_username order by created_at, id limit 1;
    if u is null then
      insert into public.users (username) values (p_username) returning id into u;
      perform public.finance_new_household(u, p_username);
    end if;
    return query select u, public.finance_household_of(u), false;
    return;
  end if;
  update public.users set username = p_username, display_name = coalesce(p_name, display_name), last_seen_at = now()
    where oidc_issuer = p_iss and oidc_subject = p_sub returning id into u;
  if u is not null then
    return query select u, public.finance_household_of(u), false;
    return;
  end if;
  if p_issuer is not null and not same_iss then
    mm := exists (select 1 from public.users x where x.oidc_issuer is null and normalize(x.username, nfc) = p_username);
  end if;
  if same_iss then
    update public.users set oidc_issuer = p_iss, oidc_subject = p_sub, username = p_username,
        display_name = coalesce(p_name, display_name), last_seen_at = now()
      where id = (select x.id from public.users x where x.oidc_issuer is null and normalize(x.username, nfc) = p_username order by x.created_at, x.id limit 1)
        and oidc_issuer is null
      returning id into u;
    if u is not null then
      return query select u, public.finance_household_of(u), false;
      return;
    end if;
  end if;
  insert into public.users (oidc_issuer, oidc_subject, username, display_name, last_seen_at)
    values (p_iss, p_sub, p_username, p_name, now()) returning id into u;
  perform public.finance_new_household(u, p_username);
  return query select u, public.finance_household_of(u), mm;
end $$;

-- A live (not revoked) ingest token by hash whose user still belongs to its household: nothing else.
create or replace function find_ingest_token(p_hash text)
  returns table (token_id uuid, user_id uuid, household_id uuid) language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$ select t.id, m.user_id, t.household_id
        from public.ingest_tokens t
        join public.memberships m on m.user_id = t.user_id and m.household_id = t.household_id
        where t.token_hash = p_hash and t.revoked_at is null $$;

-- 4. Row-level security on every data table, forced so even the table owner is bound.
alter table files enable row level security;           alter table files force row level security;
alter table accounts enable row level security;        alter table accounts force row level security;
alter table statements enable row level security;      alter table statements force row level security;
alter table transactions enable row level security;    alter table transactions force row level security;
alter table trades enable row level security;          alter table trades force row level security;
alter table holdings enable row level security;        alter table holdings force row level security;
alter table fees enable row level security;            alter table fees force row level security;
alter table rules enable row level security;           alter table rules force row level security;
alter table budgets enable row level security;         alter table budgets force row level security;
alter table goals enable row level security;           alter table goals force row level security;
alter table reimbursements enable row level security;  alter table reimbursements force row level security;
alter table settings enable row level security;        alter table settings force row level security;
alter table ingest_tokens enable row level security;   alter table ingest_tokens force row level security;
alter table parses enable row level security;          alter table parses force row level security;
alter table categories enable row level security;      alter table categories force row level security;
alter table users enable row level security;           alter table users force row level security;
alter table households enable row level security;      alter table households force row level security;
alter table memberships enable row level security;     alter table memberships force row level security;

-- 5. Ownership, grants and policies: only when the roles exist.
do $$
declare
  has_app boolean := exists (select from pg_roles where rolname = 'finance_app');
  has_owner boolean := exists (select from pg_roles where rolname = 'finance_owner');
  t text;
  r record;
  -- the household half, then the private half (a member sees shared rows and their own private ones)
  mine constant text := 'household_id = app_household()';
  shared constant text := 'household_id = app_household() and (private_to is null or private_to = app_user())';
  personal constant text := 'household_id = app_household() and (user_id is null or user_id = app_user())';
  worker constant text := ' and app_user() is null and current_setting(''app.worker'', true) = ''on''';
begin
  if not has_owner then raise warning 'role finance_owner does not exist: tables keep their owner; create the role and re-run this migration (see docs/architecture.md)'; end if;
  if not has_app then raise warning 'role finance_app does not exist: no policies or grants created, every table denies everything; create the role and re-run this migration (see docs/architecture.md)'; end if;

  if has_owner then
    -- Tables (their sequences, indexes and constraints follow).
    for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relkind = 'r' and c.relowner <> (select oid from pg_roles where rolname = 'finance_owner') loop
      execute format('alter table public.%I owner to finance_owner', r.relname);
    end loop;
    alter function app_household() owner to finance_owner;
    alter function app_user() owner to finance_owner;
    alter function finance_household_of(uuid) owner to finance_owner;
    alter function finance_new_household(uuid, text) owner to finance_owner;
    alter function resolve_identity(text, text, text, text, text) owner to finance_owner;
    alter function find_ingest_token(text) owner to finance_owner;
  end if;

  -- Nobody but the owner and finance_app may call the login-time functions.
  revoke all on function finance_household_of(uuid), finance_new_household(uuid, text),
    resolve_identity(text, text, text, text, text), find_ingest_token(text) from public;

  if has_owner then
    -- The owner is bound by FORCE too. It needs exactly what the security definer functions and the
    -- category preset seed use: the identity tables, the token lookup and the preset (household null).
    for t in select unnest(array['users', 'households', 'memberships']) loop
      execute format('drop policy if exists owner_all on %I', t);
      execute format('create policy owner_all on %I for all to finance_owner using (true) with check (true)', t);
    end loop;
    drop policy if exists owner_lookup on ingest_tokens;
    create policy owner_lookup on ingest_tokens for select to finance_owner using (true);
    drop policy if exists owner_preset on categories;
    create policy owner_preset on categories for all to finance_owner using (household_id is null) with check (household_id is null);
  end if;

  if has_app then
    revoke all on all tables in schema public from finance_app;
    revoke all on all sequences in schema public from finance_app;
    grant usage on schema public to finance_app;
    -- Data tables: DML only (no TRUNCATE, no REFERENCES, no TRIGGER). jobs holds ids, not finances: no RLS.
    grant select, insert, update, delete on files, accounts, statements, transactions, trades, holdings, fees, rules,
      budgets, goals, reimbursements, settings, ingest_tokens, parses, categories, jobs to finance_app;
    -- Identity: read what the policies allow; every write goes through resolve_identity.
    grant select on users, households, memberships to finance_app;
    -- The ledger of applied migrations: the backend and the worker read it at start to check the schema is current (no writes).
    grant select on schema_migrations to finance_app;
    grant usage, select on all sequences in schema public to finance_app;
    grant execute on function resolve_identity(text, text, text, text, text), find_ingest_token(text) to finance_app;
    grant execute on function app_household(), app_user() to finance_app;

    -- Tables with private_to
    for t in select unnest(array['files', 'accounts', 'statements', 'transactions', 'trades', 'holdings', 'fees']) loop
      execute format('drop policy if exists household on %I', t);
      execute format('create policy household on %I for all to finance_app using (%s) with check (%s)', t, shared, shared);
      execute format('drop policy if exists worker on %I', t);
      execute format('create policy worker on %I for all to finance_app using (%s) with check (%s)', t, mine || worker, mine || worker);
    end loop;
    -- Tables that are the household's alone
    for t in select unnest(array['rules', 'budgets', 'goals', 'reimbursements', 'parses']) loop
      execute format('drop policy if exists household on %I', t);
      execute format('create policy household on %I for all to finance_app using (%s) with check (%s)', t, mine, mine);
      execute format('drop policy if exists worker on %I', t);
      execute format('create policy worker on %I for all to finance_app using (%s) with check (%s)', t, mine || worker, mine || worker);
    end loop;
    -- Household values (user_id null) and the member's own personal ones
    for t in select unnest(array['settings', 'ingest_tokens']) loop
      execute format('drop policy if exists household on %I', t);
      execute format('create policy household on %I for all to finance_app using (%s) with check (%s)', t, personal, personal);
      execute format('drop policy if exists worker on %I', t);
      execute format('create policy worker on %I for all to finance_app using (%s) with check (%s)', t, mine || worker, mine || worker);
    end loop;

    -- Categories: the preset (household null) is read-only to the app, and like every table readable only inside a context;
    -- a household manages its own.
    drop policy if exists household_read on categories;
    create policy household_read on categories for select to finance_app using (app_household() is not null and (household_id is null or household_id = app_household()));
    drop policy if exists household_insert on categories;
    create policy household_insert on categories for insert to finance_app with check (household_id = app_household());
    drop policy if exists household_update on categories;
    create policy household_update on categories for update to finance_app using (household_id = app_household()) with check (household_id = app_household());
    drop policy if exists household_delete on categories;
    create policy household_delete on categories for delete to finance_app using (household_id = app_household());

    -- Identity tables (select only; see the grants): a user sees themself, their memberships and the households those name.
    drop policy if exists self on users;
    create policy self on users for select to finance_app using (id = app_user());
    drop policy if exists own on memberships;
    create policy own on memberships for select to finance_app using (user_id = app_user());
    drop policy if exists member on households;
    create policy member on households for select to finance_app
      using (id in (select m.household_id from memberships m where m.user_id = app_user()));
  end if;
end $$;

set local client_min_messages = notice;
