-- RFC 0006: a household opts in before any of its documents reach an inference provider, and a
-- member opts in before their private ones do. Both off by default, so nothing changes for anybody
-- until it is switched on. Same rules as 010: household and caller are the request's context, never
-- an argument of a write, and finance_app gets no update on households or memberships. Safe to run
-- twice.

alter table households add column if not exists llm_enabled boolean default false not null;
alter table memberships add column if not exists llm_enabled boolean default false not null;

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
-- (it has no person, so it cannot read households or memberships). Yes only if the file is the
-- household's, the household opted in, and so did the owner of everything private it holds: the file,
-- its statements and bookings, and the accounts they belong to (a shared file can feed a private
-- account). A null or unknown file: no.
create or replace function llm_file_allowed(p_household uuid, p_file uuid)
  returns boolean
  language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
    select exists (select 1 from public.households h where h.id = p_household and h.llm_enabled)
      and exists (select 1 from public.files f where f.id = p_file and f.household_id = p_household)
      and not exists (
        select 1 from (
          select f.private_to as owner from public.files f where f.id = p_file
          union select s.private_to from public.statements s where s.file_id = p_file
          union select t.private_to from public.transactions t where t.file_id = p_file
          union select a.private_to from public.accounts a where a.id in (
            select s.account_id from public.statements s where s.file_id = p_file
            union select t.account_id from public.transactions t where t.file_id = p_file)
        ) o
        where o.owner is not null and not exists (
          select 1 from public.memberships m where m.household_id = p_household and m.user_id = o.owner and m.llm_enabled))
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
end $$;
