-- RFC 0012: what the rate sync has to fetch. For each foreign currency, the earliest day anything in
-- the instance is dated: the worker's only way across households, and it gets currency and date
-- alone (as price_households_due gets ids alone). Nothing for a request made by a person.
-- finance_owner reads these tables by the owner_read policies of 010. Safe to run twice.
create or replace function fx_needs() returns table (currency text, since date) language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
  select x.currency, min(x.day)
  from (
    select t.currency, t.booking_date as day from public.transactions t where t.currency <> 'CHF'
    union all
    select a.currency, least(s.period_start, s.period_end) from public.statements s join public.accounts a on a.id = s.account_id where a.currency <> 'CHF'
  ) x
  where public.app_user() is null and x.day is not null
  group by x.currency
  $$;
--> statement-breakpoint
do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function fx_needs() owner to finance_owner;
  end if;
  revoke all on function fx_needs() from public;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant execute on function fx_needs() to finance_app;
  end if;
end $$;
