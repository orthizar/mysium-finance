-- Issue #23: what a model read from a receipt photo, and the split a person made of it. A receipt is
-- evidence: nothing here creates or changes a booking. The split belongs to the receipt, not to the
-- booking, so a re-parse that replaces the booking does not lose it (the link is carried over,
-- packages/server/src/keep-user-data.ts), deleting the statement only unlinks it, and deleting the
-- receipt's file removes it. Items are [{name, amount (integer Rappen), categoryId|null}].
create table if not exists receipts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null constraint receipts_household_id_fkey references households(id),
  private_to uuid constraint receipts_private_to_fkey references users(id),
  file_id uuid not null constraint receipts_file_id_fkey references files(id) on delete cascade,
  transaction_id uuid constraint receipts_transaction_id_fkey references transactions(id) on delete set null,
  -- The account of the booking it was applied to, kept when the booking goes: it moves with that account.
  account_id uuid constraint receipts_account_id_fkey references accounts(id) on delete set null,
  status text not null default 'review' constraint receipts_status_check check (status in ('review', 'applied')),
  merchant text not null default '',
  receipt_date date,
  currency text not null default 'CHF',
  total bigint not null,
  items jsonb not null default '[]',
  provider text not null,
  model text not null,
  prompt_version text not null,
  updated_at timestamptz not null default now(),
  constraint receipts_file_id_key unique (file_id)
);
create unique index if not exists receipts_transaction_key on receipts (transaction_id) where status = 'applied';
create index if not exists receipts_household on receipts (household_id);

alter table receipts enable row level security;
alter table receipts force row level security;

-- The splits that count, one row per booking and category: `upto - before` of `total` Rappen. A split
-- counts only while it still fits its booking: same amount, same privacy (so no total differs between
-- members, and a private booking is never described to the household), and the booking is spending.
create or replace view receipt_parts with (security_invoker = true) as
  select transaction_id, category_id, total,
    (sum(amount) over w)::bigint as upto,
    (sum(amount) over w - amount)::bigint as before
  from (
    select t.id as transaction_id, coalesce(x."categoryId", t.category_id, 'other.uncategorised') as category_id, sum(x.amount) as amount, r.total
    from receipts r
    join transactions t on t.id = r.transaction_id and t.household_id = r.household_id
      and t.private_to is not distinct from r.private_to and t.amount = -r.total
    left join categories c on c.id = t.category_id
    cross join lateral jsonb_to_recordset(r.items) as x(amount bigint, "categoryId" text)
    where r.status = 'applied' and coalesce(c.kind, 'expense') = 'expense'
    group by 1, 2, 4
  ) g
  window w as (partition by transaction_id order by category_id rows unbounded preceding);

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

do $$
declare
  mine constant text := 'household_id = app_household()';
  shared constant text := 'household_id = app_household() and (private_to is null or private_to = app_user())';
  worker constant text := ' and app_user() is null and current_setting(''app.worker'', true) = ''on''';
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter table receipts owner to finance_owner;
    alter view receipt_parts owner to finance_owner;
    -- FORCE binds the owner, which file_has_foreign_private_rows runs as.
    drop policy if exists owner_read on receipts;
    create policy owner_read on receipts for select to finance_owner using (true);
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select, insert, update, delete on receipts to finance_app;
    grant select on receipt_parts to finance_app;
    drop policy if exists household on receipts;
    execute format('create policy household on receipts for all to finance_app using (%s) with check (%s)', shared, shared);
    drop policy if exists worker on receipts;
    execute format('create policy worker on receipts for all to finance_app using (%s) with check (%s)', mine || worker, mine || worker);
  end if;
end $$;

-- 013's answer to "would deleting this file remove another member's private rows", now with receipts:
-- their cascade, and the booking a re-parse set a receipt's link aside for.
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
  perform public.finance_reads_all(array['public.statements', 'public.transactions', 'public.trades', 'public.holdings', 'public.fees', 'public.reimbursements', 'public.receipts']::regclass[]);
  return exists (select 1 from public.statements x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.transactions x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.trades x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.holdings x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.fees x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.receipts x where x.household_id = h and x.file_id = p_file and x.private_to <> me)
      or exists (select 1 from public.reimbursements r
                 join public.transactions e on e.id = r.expense_id
                 join public.transactions i on i.id = r.income_id
                 where r.household_id = h and (e.file_id = p_file or i.file_id = p_file) and (e.private_to <> me or i.private_to <> me))
      -- and what waits for a re-parse (reparse_carry, 018: resolved when this runs, not when it is created)
      or exists (select 1 from public.reparse_carry c, unnest(array['booking', 'expense', 'income', 'matched']) side
                 where c.household_id = h and (c.file_id = p_file or c.other_file_id = p_file) and c.data -> side ->> 'privateTo' <> me::text);
end $$;

reset client_min_messages;
