-- RFC 0012 step 4: the rate of a day as a function, so that bookings (the view) and balances
-- (converted by the server at their own day) follow one rule. The view is the same as in 029 but for
-- reading it. Security invoker, so row-level security applies to whoever asks. Safe to run twice.
-- Which rate applies to currency `p_currency` on day `p_day` for a row of household `p_household`
-- private to `p_private_to`: of the entered rates (dated as_of) and the synced ones (dated
-- published_on) within the 10 days up to and including the day, the newest; on the same day the
-- entered one, a private before the shared one, then the earliest synced day. No row without one.
create or replace function fx_rate_on(p_household uuid, p_currency text, p_day date, p_private_to uuid)
  returns table (rate numeric) language sql stable
  as $$
  select c.rate from (
    select m.rate, m.as_of as day, 0 as origin, m.private_to is null as shared, m.as_of as on_day
    from public.fx_rates m
    where m.household_id = p_household and m.currency = p_currency
      and (m.private_to is null or m.private_to = p_private_to)
      and m.as_of between p_day - 9 and p_day
    union all
    select h.rate, h.published_on, 1, true, h.date
    from public.fx_history h
    where h.currency = p_currency and h.date between p_day - 9 and p_day and h.published_on >= p_day - 9
  ) c
  order by c.day desc, c.origin, c.shared, c.on_day
  limit 1
  $$;
--> statement-breakpoint
create or replace view transactions_chf with (security_invoker = true) as
  select t.*,
    case when t.currency = 'CHF' then t.amount else round(t.amount * x.rate)::bigint end as amount_chf
  from transactions t
  left join lateral fx_rate_on(t.household_id, t.currency, t.booking_date, t.private_to) x on t.currency <> 'CHF';
--> statement-breakpoint
do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function fx_rate_on(uuid, text, date, uuid) owner to finance_owner;
  end if;
  revoke all on function fx_rate_on(uuid, text, date, uuid) from public;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant execute on function fx_rate_on(uuid, text, date, uuid) to finance_app;
  end if;
end $$;
