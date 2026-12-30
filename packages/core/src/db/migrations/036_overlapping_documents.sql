-- RFC 0013: documents may overlap. A booking several of them show is stored once, under one
-- (transactions.file_id), and every one of them is a source. `line` is that document's own reading of
-- it, so that the booking can move to another source when its document goes.
-- Safe to run twice.
alter table booking_sources add column if not exists line jsonb;
-- The period is that of the balances (camt.053 without one): only then is a shared day a boundary.
alter table statements add column if not exists opening_dated boolean not null default false;

alter table transactions no force row level security;
alter table booking_sources no force row level security;

update booking_sources s set line = jsonb_build_object('text', t.text, 'details', to_jsonb(t.details), 'boxes', t.boxes,
  'valueDate', t.value_date, 'purchaseDate', t.purchase_date, 'categoryHint', t.category_hint, 'fx', t.fx)
from transactions t
where s.line is null and s.transaction_id = t.id and s.file_id = t.file_id and s.kind in ('statement', 'camt053', 'csv');

alter table transactions force row level security;
alter table booking_sources force row level security;

create or replace function booking_source_of_line() returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into public.booking_sources (household_id, private_to, transaction_id, file_id, kind, amount, currency, date, purchase_date, merchant, line)
  select new.household_id, new.private_to, new.id, new.file_id, case when f.kind in ('camt053', 'csv') then f.kind else 'statement' end,
         new.amount, new.currency, new.booking_date, new.purchase_date, new.text,
         jsonb_build_object('text', new.text, 'details', to_jsonb(new.details), 'boxes', new.boxes,
           'valueDate', new.value_date, 'purchaseDate', new.purchase_date, 'categoryHint', new.category_hint, 'fx', new.fx)
  from public.files f where f.id = new.file_id and new.household_id is not null;
  return null;
end $$;

-- What may show what goes with p_file (013): now a document that reads more lines than it is a source
-- of. That is one held for contradicting p_file, or one read before every source was recorded.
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
  perform public.finance_reads_all(array['public.files', 'public.parses', 'public.statements', 'public.booking_sources', 'public.trades', 'public.holdings', 'public.fees']::regclass[]);
  return query
    select p.file_id from public.parses p
    where p.household_id = h and p.current and p.file_id <> p_file and (
      (coalesce((p.summary ->> 'count')::int, 0) > (select count(*) from public.booking_sources b where b.household_id = h and b.file_id = p.file_id and b.kind in ('statement', 'camt053', 'csv'))
        and exists (select 1 from public.statements s where s.household_id = h and s.file_id = p_file and (
          coalesce((p.summary ->> 'statements')::int, 1) > 1 -- the summary of a multi-statement file has only its outer dates
          or (coalesce(s.period_start::text, '') <= coalesce(p.summary ->> 'periodEnd', '9999')
              and coalesce(p.summary ->> 'periodStart', '') <= coalesce(s.period_end::text, '9999')))))
      or (p.summary ->> 'kind' = 'evidence' and (
        exists (select 1 from public.trades x where x.household_id = h and x.file_id = p_file)
        or exists (select 1 from public.holdings x where x.household_id = h and x.file_id = p_file)
        or exists (select 1 from public.fees x where x.household_id = h and x.file_id = p_file))));
end $$;

-- files_supporting reads booking_sources as the owner, and asks for this policy by name (013).
do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    drop policy if exists owner_read on booking_sources;
    create policy owner_read on booking_sources for select to finance_owner using (true);
  end if;
end $$;
