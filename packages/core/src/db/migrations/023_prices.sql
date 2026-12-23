-- RFC 0007: prices for valuing holdings. Unit prices are exact CHF decimals; values are computed
-- as integer Rappen when read. One row per instrument, day and source: intraday crypto prices replace
-- each other. price_status is also the list of coins a household follows.
create table if not exists prices (
  household_id uuid not null references households(id) on delete cascade,
  instrument text not null,
  as_of date not null,
  price numeric(28, 10) not null check (price > 0),
  source text not null check (source in ('manual', 'csv', 'kraken')),
  fetched_at timestamptz not null default now(),
  primary key (household_id, instrument, as_of, source)
);
--> statement-breakpoint
create table if not exists price_status (
  household_id uuid not null references households(id) on delete cascade,
  instrument text not null,
  checked_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  primary key (household_id, instrument)
);
--> statement-breakpoint
alter table prices enable row level security;
--> statement-breakpoint
alter table prices force row level security;
--> statement-breakpoint
alter table price_status enable row level security;
--> statement-breakpoint
alter table price_status force row level security;
--> statement-breakpoint
-- The households with a followed coin not checked since p_before: the worker's only way across
-- households, and it gets ids alone.
create or replace function price_households_due(p_before timestamptz) returns setof uuid language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$ select distinct s.household_id from public.price_status s
        where s.instrument like 'crypto:%' and (s.checked_at is null or s.checked_at < p_before) $$;
--> statement-breakpoint
do $$
declare
  has_app boolean := exists (select from pg_roles where rolname = 'finance_app');
  has_owner boolean := exists (select from pg_roles where rolname = 'finance_owner');
  t text;
  mine constant text := 'household_id = app_household()';
  worker constant text := ' and app_user() is null and current_setting(''app.worker'', true) = ''on''';
begin
  if has_owner then
    alter table prices owner to finance_owner;
    alter table price_status owner to finance_owner;
    alter function price_households_due(timestamptz) owner to finance_owner;
    drop policy if exists owner_read on price_status;
    create policy owner_read on price_status for select to finance_owner using (true);
  end if;
  revoke all on function price_households_due(timestamptz) from public;
  if has_app then
    grant select, insert, update, delete on prices, price_status to finance_app;
    grant execute on function price_households_due(timestamptz) to finance_app;
    for t in select unnest(array['prices', 'price_status']) loop
      execute format('drop policy if exists household on %I', t);
      execute format('create policy household on %I for all to finance_app using (%s) with check (%s)', t, mine, mine);
      execute format('drop policy if exists worker on %I', t);
      execute format('create policy worker on %I for all to finance_app using (%s) with check (%s)', t, mine || worker, mine || worker);
    end loop;
  end if;
end $$;
