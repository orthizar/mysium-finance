-- RFC 0012 step 2: exchange rates, in CHF per one unit of a foreign currency. `fx_rates` holds what a
-- member entered (shared, or private like a receipt); `fx_history` the synced daily rates, the same
-- for the whole instance. The view `transactions_chf` converts each booking when it is read, so a new
-- or changed rate corrects past figures at once; no amount is ever rewritten.
-- Safe to run twice.
create table if not exists fx_rates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null constraint fx_rates_household_id_fkey references households(id),
  private_to uuid constraint fx_rates_private_to_fkey references users(id),
  currency text not null constraint fx_rates_currency_check check (currency <> 'CHF'),
  as_of date not null,
  rate numeric(20, 10) not null constraint fx_rates_rate_check check (rate > 0),
  constraint fx_rates_day_key unique nulls not distinct (household_id, currency, as_of, private_to)
);
--> statement-breakpoint
-- One row per calendar day; a weekend or holiday carries the last published rate and its date.
create table if not exists fx_history (
  currency text not null,
  date date not null,
  rate numeric(20, 10) not null constraint fx_history_rate_check check (rate > 0),
  published_on date not null,
  provider text not null,
  constraint fx_history_pkey primary key (currency, date),
  constraint fx_history_published_check check (published_on <= date)
);
--> statement-breakpoint
-- Which rate applies to a booking on day D: of the member-entered rates (dated as_of) and the synced
-- ones (dated published_on) within the 10 days up to and including D, the newest; on the same day the
-- entered one. Only rates everybody who sees the booking may see are candidates: shared ones, or ones
-- private to the same person as the row (that one before the shared one of its day).
-- Rows of one publication (a weekend's) may disagree when the provider was changed: the earliest day,
-- the publication's own, decides, so the choice does not depend on the query plan.
-- `amount_chf` is null without a rate. `t.*` is fixed when the view is created: a migration that adds
-- a column to transactions creates the view again.
create or replace view transactions_chf with (security_invoker = true) as
  select t.*,
    case when t.currency = 'CHF' then t.amount else round(t.amount * x.rate)::bigint end as amount_chf
  from transactions t
  left join lateral (
    select c.rate from (
      select m.rate, m.as_of as day, 0 as origin, m.private_to is null as shared, m.as_of as on_day
      from fx_rates m
      where m.household_id = t.household_id and m.currency = t.currency
        and (m.private_to is null or m.private_to = t.private_to)
        and m.as_of between t.booking_date - 9 and t.booking_date
      union all
      select h.rate, h.published_on, 1, true, h.date
      from fx_history h
      where h.currency = t.currency and h.date between t.booking_date - 9 and t.booking_date
        and h.published_on >= t.booking_date - 9
    ) c
    order by c.day desc, c.origin, c.shared, c.on_day
    limit 1
  ) x on t.currency <> 'CHF';
--> statement-breakpoint
alter table fx_rates enable row level security;
alter table fx_rates force row level security;
alter table fx_history enable row level security;
alter table fx_history force row level security;
--> statement-breakpoint
set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

-- add_household_member as in 010, and a household that holds rates is not empty: moving its only
-- member away would strand them.
create or replace function add_household_member(p_username text, p_role text default 'member')
  returns table (user_id uuid, username text, display_name text, role text)
  language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
#variable_conflict use_column
declare
  h uuid := public.app_household();
  me uuid := public.app_user();
  nm text;
  n int;
  target uuid;
  other uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('household-membership', 0));
  if h is null or me is null or not exists (select 1 from public.memberships m where m.household_id = h and m.user_id = me and m.role = 'admin') then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  if p_role is null or p_role not in ('admin', 'member') then raise exception 'invalid' using errcode = 'FH400'; end if;
  nm := normalize(btrim(coalesce(p_username, ''), E' \t\r\n'), nfc);
  if nm = '' or pg_catalog.length(nm) > 200 then raise exception 'invalid' using errcode = 'FH400'; end if;
  select count(*)::int, (array_agg(u.id order by u.created_at, u.id))[1] into n, target
    from public.users u where normalize(u.username, nfc) = nm;
  if n = 0 then raise exception 'unknown_user' using errcode = 'FH404'; end if;
  if n > 1 then raise exception 'ambiguous_user' using errcode = 'FH409'; end if;
  if exists (select 1 from public.memberships m where m.household_id = h and m.user_id = target) then
    raise exception 'already_member' using errcode = 'FH409';
  end if;
  -- First check every other household of the target, then change anything.
  for other in select m.household_id from public.memberships m where m.user_id = target loop
    if exists (select 1 from public.memberships x where x.household_id = other and x.user_id <> target)
       or exists (select 1 from public.files x where x.household_id = other)
       or exists (select 1 from public.accounts x where x.household_id = other)
       or exists (select 1 from public.rules x where x.household_id = other)
       or exists (select 1 from public.budgets x where x.household_id = other)
       or exists (select 1 from public.goals x where x.household_id = other)
       or exists (select 1 from public.settings x where x.household_id = other)
       or exists (select 1 from public.categories x where x.household_id = other)
       or exists (select 1 from public.ingest_tokens x where x.household_id = other)
       or exists (select 1 from public.fx_rates x where x.household_id = other)
       or exists (select 1 from public.jobs x where x.household_id = other) then
      raise exception 'other_household' using errcode = 'FH409';
    end if;
  end loop;
  for other in select m.household_id from public.memberships m where m.user_id = target loop
    delete from public.memberships x where x.household_id = other and x.user_id = target;
    delete from public.households x where x.id = other;
  end loop;
  insert into public.memberships (household_id, user_id, role) values (h, target, p_role);
  return query select u.id, u.username, u.display_name, p_role from public.users u where u.id = target;
end $$;
--> statement-breakpoint
do $$
declare
  mine constant text := 'household_id = app_household()';
  shared constant text := 'household_id = app_household() and (private_to is null or private_to = app_user())';
  worker constant text := 'app_user() is null and current_setting(''app.worker'', true) = ''on''';
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter table fx_rates owner to finance_owner;
    alter table fx_history owner to finance_owner;
    alter view transactions_chf owner to finance_owner;
    -- FORCE binds the owner, which add_household_member runs as.
    drop policy if exists owner_read on fx_rates;
    create policy owner_read on fx_rates for select to finance_owner using (true);
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select, insert, update, delete on fx_rates to finance_app;
    -- A stored day is never changed: no update, no delete.
    grant select, insert on fx_history to finance_app;
    grant select on transactions_chf to finance_app;
    drop policy if exists household on fx_rates;
    execute format('create policy household on fx_rates for all to finance_app using (%s) with check (%s)', shared, shared);
    drop policy if exists worker on fx_rates;
    execute format('create policy worker on fx_rates for all to finance_app using (%s) with check (%s)', mine || ' and ' || worker, mine || ' and ' || worker);
    -- Public figures without a household: any context reads them, only the worker writes.
    drop policy if exists readers on fx_history;
    execute format('create policy readers on fx_history for select to finance_app using (app_household() is not null or (%s))', worker);
    drop policy if exists worker on fx_history;
    execute format('create policy worker on fx_history for insert to finance_app with check (%s)', worker);
  end if;
end $$;

reset client_min_messages;
