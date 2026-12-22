-- RFC 0006: a household opts in before any of its documents reach an inference provider. Off by
-- default, so nothing changes for anybody until an admin switches it on. Same rules as 010: the
-- household is the request's context, never an argument of a write, and finance_app gets no update on
-- households. Safe to run twice.

alter table households add column if not exists llm_enabled boolean default false not null;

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

-- The worker's question before it claims a job or sends a document. It has no person, so it cannot
-- read households; this answers one flag for one id (null and unknown households: false).
create or replace function household_llm_enabled(p_household uuid)
  returns boolean
  language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$ select coalesce((select h.llm_enabled from public.households h where h.id = p_household), false) $$;

revoke all on function set_household_llm(boolean), household_llm_enabled(uuid) from public;

do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function set_household_llm(boolean) owner to finance_owner;
    alter function household_llm_enabled(uuid) owner to finance_owner;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant execute on function set_household_llm(boolean), household_llm_enabled(uuid) to finance_app;
  end if;
end $$;
