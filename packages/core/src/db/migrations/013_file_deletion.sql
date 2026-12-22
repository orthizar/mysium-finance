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
-- remove another member's private rows that way (a shared file can feed somebody's private account),
-- nor their payback links between a booking of this file and a private one.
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
  perform public.finance_reads_all(array['public.statements', 'public.transactions', 'public.trades', 'public.holdings', 'public.fees', 'public.reimbursements']::regclass[]);
  return exists (select 1 from public.statements x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.transactions x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.trades x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.holdings x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.fees x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.reimbursements r
                 join public.transactions e on e.id = r.expense_id
                 join public.transactions i on i.id = r.income_id
                 where r.household_id = h and (e.file_id = p_file or i.file_id = p_file) and (e.private_to <> me or i.private_to <> me))
      -- and what waits for a re-parse (reparse_carry, 018: resolved when this runs, not when it is created)
      or exists (select 1 from public.reparse_carry c, unnest(array['booking', 'expense', 'income']) side
                 where c.household_id = h and (c.file_id = p_file or c.other_file_id = p_file) and c.data -> side ->> 'privateTo' <> me::text);
end $$;

-- A booking, trade or fee that several documents show is stored once, under one of them. These are the
-- household's other files that may show what goes with p_file, to be parsed again: those that stored
-- fewer bookings than they read in an overlapping period, and, when p_file has investment rows, the
-- evidence documents. Ids only; some may be private to another member.
create or replace function files_supporting(p_file uuid) returns setof uuid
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
  perform public.finance_reads_all(array['public.files', 'public.parses', 'public.statements', 'public.transactions', 'public.trades', 'public.holdings', 'public.fees']::regclass[]);
  return query
    select p.file_id from public.parses p
    where p.household_id = h and p.current and p.file_id <> p_file and (
      (coalesce((p.summary ->> 'count')::int, 0) > (select count(*) from public.transactions t where t.household_id = h and t.file_id = p.file_id)
        and exists (select 1 from public.statements s where s.household_id = h and s.file_id = p_file and (
          coalesce((p.summary ->> 'statements')::int, 1) > 1 -- the summary of a multi-statement file has only its outer dates
          or (coalesce(s.period_start::text, '') <= coalesce(p.summary ->> 'periodEnd', '9999')
              and coalesce(p.summary ->> 'periodStart', '') <= coalesce(s.period_end::text, '9999')))))
      or (p.summary ->> 'kind' = 'evidence' and (
        exists (select 1 from public.trades x where x.household_id = h and x.file_id = p_file)
        or exists (select 1 from public.holdings x where x.household_id = h and x.file_id = p_file)
        or exists (select 1 from public.fees x where x.household_id = h and x.file_id = p_file))));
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

revoke all on function finance_reads_all(regclass[]), file_has_foreign_private_rows(uuid), blob_referenced(text), blob_hashes(), files_supporting(uuid) from public;

do $$
declare
  t text;
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function finance_reads_all(regclass[]) owner to finance_owner;
    alter function file_has_foreign_private_rows(uuid) owner to finance_owner;
    alter function blob_referenced(text) owner to finance_owner;
    alter function blob_hashes() owner to finance_owner;
    alter function files_supporting(uuid) owner to finance_owner;
    for t in select unnest(array['trades', 'holdings', 'fees', 'reimbursements', 'parses']) loop
      execute format('drop policy if exists owner_read on %I', t);
      execute format('create policy owner_read on %I for select to finance_owner using (true)', t);
    end loop;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant execute on function file_has_foreign_private_rows(uuid), blob_referenced(text), blob_hashes(), files_supporting(uuid) to finance_app;
  end if;
end $$;

set local client_min_messages = notice;
