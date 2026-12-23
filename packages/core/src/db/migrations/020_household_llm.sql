-- RFC 0006: a household opts in before any of its documents reach an inference provider, and a
-- member opts in before their private ones do. Both off by default, so nothing changes for anybody
-- until it is switched on. Same rules as 010: household and caller are the request's context, never
-- an argument of a write, and finance_app gets no update on households or memberships. Safe to run
-- twice.

alter table households add column if not exists llm_enabled boolean default false not null;
alter table memberships add column if not exists llm_enabled boolean default false not null;
-- Parses from before this column did not record every account they read: false until parsed again.
alter table parses add column if not exists consent_keys boolean default false not null;
alter table jobs add column if not exists busy_count integer default 0 not null;

-- The switch: an admin of the household in context.
create or replace function set_household_llm(p_enabled boolean)
  returns boolean
  language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
declare
  h uuid := public.app_household();
  me uuid := public.app_user();
begin
  if h is null or me is null or not exists (select 1 from public.memberships m where m.household_id = h and m.user_id = me and m.role = 'admin') then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  if p_enabled is null then raise exception 'invalid' using errcode = 'FH400'; end if;
  update public.households x set llm_enabled = p_enabled where x.id = h;
  return p_enabled;
end $$;

-- A member's own switch: theirs alone, in the household in context. Leaving the household drops it.
create or replace function set_member_llm(p_enabled boolean)
  returns boolean
  language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if p_enabled is null then raise exception 'invalid' using errcode = 'FH400'; end if;
  update public.memberships m set llm_enabled = p_enabled where m.household_id = public.app_household() and m.user_id = public.app_user();
  if not found then raise exception 'not_admin' using errcode = 'FH403'; end if;
  return p_enabled;
end $$;

-- May this document go to a model? Asked by the worker before it claims a job and before every call
-- (it has no person, so it cannot read households or memberships). When unsure, no. Yes only if the
-- file is the household's, the household opted in, and so did:
--  * the owner of everything private it holds: the file, its statements and bookings, the accounts
--    they belong to (a shared file can feed a private account), and any account whose number a parse
--    of it read, booked or not;
--  * nothing while a current parse predates `consent_keys`: it may name an account nobody recorded;
--  * the uploader, unless a clean parse booked it: a scan, an unknown layout or a parse in review can
--    concern anyone's account, and its uploader is the one to ask. No known uploader: no.
create or replace function llm_file_allowed(p_household uuid, p_file uuid)
  returns boolean
  language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
    with f as (
      select x.id, x.private_to, x.uploaded_by from public.files x where x.id = p_file and x.household_id = p_household
    ), opted as (
      select m.user_id from public.memberships m where m.household_id = p_household and m.llm_enabled
    ), booked as (
      select s.account_id, s.private_to from public.statements s where s.file_id = p_file
      union all select t.account_id, t.private_to from public.transactions t where t.file_id = p_file
    ), read_numbers as (
      select upper(regexp_replace(n.number, '\s', '', 'g')) as number
      from public.parses p
      cross join lateral (
        select p.summary->>'account' union all select p.summary->>'readAccount'
        union all select jsonb_array_elements_text(case when jsonb_typeof(p.summary->'accounts') = 'array' then p.summary->'accounts' else '[]' end)
      ) n(number)
      where p.file_id = p_file and n.number <> ''
    ), owners as (
      select f.private_to as owner from f
      union select b.private_to from booked b
      union select a.private_to from public.accounts a where a.id in (select b.account_id from booked b)
      union select a.private_to from public.accounts a
        where a.household_id = p_household and upper(regexp_replace(a.number, '\s', '', 'g')) in (select r.number from read_numbers r)
    )
    select exists (select 1 from public.households h where h.id = p_household and h.llm_enabled)
      and exists (select 1 from f)
      and not exists (select 1 from public.parses p where p.file_id = p_file and p.current and not p.consent_keys)
      and not exists (select 1 from owners o where o.owner is not null and o.owner not in (select user_id from opted))
      and (
        (exists (select 1 from public.parses p where p.file_id = p_file and p.current and p.status = 'ok') and exists (select 1 from booked))
        or exists (select 1 from f join opted o on o.user_id = f.uploaded_by)
      )
  $$;

revoke all on function set_household_llm(boolean), set_member_llm(boolean), llm_file_allowed(uuid, uuid) from public;

do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function set_household_llm(boolean) owner to finance_owner;
    alter function set_member_llm(boolean) owner to finance_owner;
    alter function llm_file_allowed(uuid, uuid) owner to finance_owner;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant execute on function set_household_llm(boolean), set_member_llm(boolean), llm_file_allowed(uuid, uuid) to finance_app;
  end if;
  -- llm_file_allowed reads what a parse found; FORCE binds the owner, and 010 gave it no policy here.
  if exists (select from pg_roles where rolname = 'finance_owner') then
    drop policy if exists owner_read on parses;
    create policy owner_read on parses for select to finance_owner using (true);
  end if;
end $$;
