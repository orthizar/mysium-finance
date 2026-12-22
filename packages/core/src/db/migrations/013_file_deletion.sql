-- RFC 0003, Deletion: what a request and the worker must know beyond their row-level security wall.
-- Both answers are security definer functions owned by finance_owner, as in 010. An answer of "no" lets
-- something be deleted, so each function refuses to answer (raises) unless it can see every row.
-- Safe to run twice.

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

-- Whether the function's role reads every row of these tables (the owner_read policy). Without it,
-- forced row-level security would make "nothing found" mean "nothing visible".
create or replace function finance_reads_all(p_tables regclass[]) returns void language plpgsql stable
  set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if exists (
    select 1 from unnest(p_tables) t(rel)
    where not exists (
      select 1 from pg_catalog.pg_policy p
      where p.polrelid = t.rel and p.polname = 'owner_read'
        and (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user) = any (p.polroles))
  ) then
    raise exception 'cannot see every row: the roles of migration 009 are missing (re-run 009, 010 and 013)';
  end if;
end $$;

-- Deleting a file cascades to its rows, and a cascade ignores row-level security. A member must not
-- remove another member's private rows that way (a shared file can feed somebody's private account).
create or replace function file_has_foreign_private_rows(p_file uuid) returns boolean
  language plpgsql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
declare
  h uuid := public.app_household();
  me uuid := public.app_user();
begin
  if h is null or me is null or not exists (select 1 from public.memberships m where m.household_id = h and m.user_id = me) then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  perform public.finance_reads_all(array['public.statements', 'public.transactions', 'public.trades', 'public.holdings', 'public.fees']::regclass[]);
  return exists (select 1 from public.statements x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.transactions x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.trades x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.holdings x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.fees x where x.household_id = h and x.file_id = p_file and x.private_to <> me);
end $$;

-- Whether ANY household has a file with these bytes. For the worker only: a request never learns
-- what another household holds.
create or replace function blob_referenced(p_sha256 text) returns boolean
  language plpgsql volatile security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if public.app_user() is not null or coalesce(current_setting('app.worker', true), '') <> 'on' then
    raise exception 'worker only' using errcode = '42501';
  end if;
  perform public.finance_reads_all(array['public.files']::regclass[]);
  return exists (select 1 from public.files f where f.sha256 = p_sha256);
end $$;

-- Every hash any household has a file with, for the worker's scrub: hashes only, no household.
create or replace function blob_hashes() returns setof text
  language plpgsql volatile security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if public.app_user() is not null or coalesce(current_setting('app.worker', true), '') <> 'on' then
    raise exception 'worker only' using errcode = '42501';
  end if;
  perform public.finance_reads_all(array['public.files']::regclass[]);
  return query select distinct f.sha256 from public.files f;
end $$;

revoke all on function finance_reads_all(regclass[]), file_has_foreign_private_rows(uuid), blob_referenced(text), blob_hashes() from public;

do $$
declare
  t text;
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function finance_reads_all(regclass[]) owner to finance_owner;
    alter function file_has_foreign_private_rows(uuid) owner to finance_owner;
    alter function blob_referenced(text) owner to finance_owner;
    alter function blob_hashes() owner to finance_owner;
    for t in select unnest(array['trades', 'holdings', 'fees']) loop
      execute format('drop policy if exists owner_read on %I', t);
      execute format('create policy owner_read on %I for select to finance_owner using (true)', t);
    end loop;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant execute on function file_has_foreign_private_rows(uuid), blob_referenced(text), blob_hashes() to finance_app;
  end if;
end $$;

set local client_min_messages = notice;
