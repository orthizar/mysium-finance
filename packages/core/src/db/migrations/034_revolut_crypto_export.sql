-- Revolut's crypto export: trades and fees in their own currency (RFC 0012's pattern: stored as
-- printed, converted when read), exact quantities, sells, holdings that are a quantity alone, and
-- the uploader's "this is the all-time export". Safe to run twice.
alter table files add column if not exists all_time boolean not null default false;
--> statement-breakpoint
alter table trades add column if not exists currency text not null default 'CHF';
--> statement-breakpoint
alter table fees add column if not exists currency text not null default 'CHF';
--> statement-breakpoint
-- The view of a first run holds the columns being widened.
drop view if exists trades_chf;
--> statement-breakpoint
alter table trades alter column units type numeric(30, 10), alter column price type numeric(28, 10);
--> statement-breakpoint
alter table holdings alter column units type numeric(30, 10), alter column price type numeric(28, 10);
--> statement-breakpoint
alter table trades drop constraint if exists trades_kind_check;
--> statement-breakpoint
alter table trades add constraint trades_kind_check check (kind in ('buy', 'sell', 'reinvest', 'distribution', 'fee'));
--> statement-breakpoint
alter table holdings alter column price drop not null, alter column value drop not null;
--> statement-breakpoint
alter table holdings drop constraint if exists holdings_source_check;
--> statement-breakpoint
alter table holdings add constraint holdings_source_check check (source in ('statement', 'tax', 'export'));
--> statement-breakpoint
alter table holdings drop constraint if exists holdings_value_check;
--> statement-breakpoint
alter table holdings add constraint holdings_value_check check (source = 'export' or (price is not null and value is not null));
--> statement-breakpoint
-- A crypto export keeps its rows file by file (counted once when read), so its rows are left out of
-- the one-row-per-depot indexes.
drop index if exists trades_depot_key;
--> statement-breakpoint
create unique index if not exists trades_depot_key on trades (household_id, dedupe_key, account) where account is not null and account <> 'Revolut Crypto';
--> statement-breakpoint
drop index if exists fees_depot_key;
--> statement-breakpoint
create unique index if not exists fees_depot_key on fees (household_id, dedupe_key) where account is not null and account <> 'Revolut Crypto';
--> statement-breakpoint
drop index if exists holdings_depot_key;
--> statement-breakpoint
create unique index if not exists holdings_depot_key on holdings (household_id, as_of, isin, account, source) where account is not null and source <> 'export';
--> statement-breakpoint
-- As transactions_chf (033): the rate of the trade's day, null without one. `t.*` is fixed when the
-- view is created: a migration that adds a column creates the view again.
create or replace view trades_chf with (security_invoker = true) as
  select t.*,
    case when t.currency = 'CHF' then t.gross else round(t.gross * x.rate)::bigint end as gross_chf,
    case when t.currency = 'CHF' then t.commission else round(t.commission * x.rate)::bigint end as commission_chf,
    case when t.currency = 'CHF' then t.total else round(t.total * x.rate)::bigint end as total_chf
  from trades t
  left join lateral fx_rate_on(t.household_id, t.currency, t.trade_date, t.private_to) x on t.currency <> 'CHF';
--> statement-breakpoint
create or replace view fees_chf with (security_invoker = true) as
  select f.*,
    case when f.currency = 'CHF' then f.amount else round(f.amount * x.rate)::bigint end as amount_chf
  from fees f
  left join lateral fx_rate_on(f.household_id, f.currency, f.fee_date, f.private_to) x on f.currency <> 'CHF';
--> statement-breakpoint
-- fx_needs as in 031, with the days of foreign trades and fees.
create or replace function fx_needs() returns table (currency text, since date) language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
  select x.currency, min(x.day)
  from (
    select t.currency, t.booking_date as day from public.transactions t where t.currency <> 'CHF'
    union all
    select a.currency, least(s.period_start, s.period_end) from public.statements s join public.accounts a on a.id = s.account_id where a.currency <> 'CHF'
    union all
    select t.currency, t.trade_date from public.trades t where t.currency <> 'CHF'
    union all
    select f.currency, f.fee_date from public.fees f where f.currency <> 'CHF'
  ) x
  where public.app_user() is null and x.day is not null
  group by x.currency
  $$;
--> statement-breakpoint
do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter view trades_chf owner to finance_owner;
    alter view fees_chf owner to finance_owner;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select on trades_chf, fees_chf to finance_app;
  end if;
end $$;
