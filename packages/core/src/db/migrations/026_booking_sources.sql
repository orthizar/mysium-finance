-- RFC 0010, steps 1 to 3: every sighting of a payment is kept in `booking_sources`, and a phone
-- event may create an unconfirmed booking (a transaction without a file).
--
-- `transactions` stays the single row that lists and totals read. `file_id` null = unconfirmed: no
-- statement, camt.053 or CSV names it. `held` says why a row is listed but not counted:
--   duplicate  a statement line may be the same payment, and which is not guessed
--   uncovered  statements cover its days and do not contain it
--   foreign    not in CHF, so its amount cannot be added to CHF totals
--
-- The rows of statements, CSVs, camt.053 files and applied receipts are kept by triggers, so that no
-- path that writes a booking can forget them. Event rows are written by the server.

alter table transactions alter column file_id drop not null;
alter table transactions add column if not exists held text constraint transactions_held_check check (held in ('duplicate', 'uncovered', 'foreign'));

alter table ingest_tokens add column if not exists scope text not null default 'upload' constraint ingest_tokens_scope_check check (scope in ('upload', 'events'));

create table if not exists booking_sources (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null constraint booking_sources_household_id_fkey references households(id),
  private_to uuid constraint booking_sources_private_to_fkey references users(id),
  -- The booking it belongs to; null while an event waits (no account for its card, or dismissed).
  transaction_id uuid constraint booking_sources_transaction_id_fkey references transactions(id) on delete set null,
  file_id uuid constraint booking_sources_file_id_fkey references files(id) on delete cascade,
  kind text not null constraint booking_sources_kind_check check (kind in ('statement', 'camt053', 'csv', 'receipt', 'confirmation', 'wallet', 'notification')),
  amount bigint not null,
  currency text not null default 'CHF',
  date date not null,
  purchase_date date,
  occurred_at timestamptz,
  merchant text not null default '',
  -- Events only from here on.
  user_id uuid constraint booking_sources_user_id_fkey references users(id),
  token_id uuid constraint booking_sources_token_id_fkey references ingest_tokens(id) on delete set null,
  card text,
  account_id uuid constraint booking_sources_account_id_fkey references accounts(id) on delete set null,
  idempotency_key text,
  -- The dedupe key of the line the person chose: taken again when its file is read again.
  chosen_key text,
  -- The person said this is a payment of its own: never matched to a statement line again.
  separate boolean not null default false,
  -- Deleted by the person; kept so that a retried request does not bring it back.
  dismissed_at timestamptz,
  -- What the person had entered on a booking that went away, for the booking that follows it.
  kept jsonb,
  created_at timestamptz not null default now(),
  constraint booking_sources_idempotency_key unique (household_id, user_id, idempotency_key)
);
create index if not exists booking_sources_household on booking_sources (household_id);
create index if not exists booking_sources_transaction on booking_sources (transaction_id);
create index if not exists booking_sources_file on booking_sources (file_id);
-- Each booking is used by one event at most (from one phone source; RFC 0010 step 4 may join several).
create unique index if not exists booking_sources_event_key on booking_sources (transaction_id) where kind in ('wallet', 'notification');

-- The account a member assigned to a card, once.
create table if not exists event_cards (
  household_id uuid not null constraint event_cards_household_id_fkey references households(id),
  user_id uuid not null constraint event_cards_user_id_fkey references users(id),
  source text not null,
  card text not null,
  account_id uuid not null constraint event_cards_account_id_fkey references accounts(id) on delete cascade,
  constraint event_cards_pkey primary key (household_id, user_id, source, card)
);

-- Backfill: every booking and applied receipt there is. FORCE would hide the rows from the owner.
alter table files no force row level security;
alter table transactions no force row level security;
alter table receipts no force row level security;
alter table parses no force row level security;

insert into booking_sources (household_id, private_to, transaction_id, file_id, kind, amount, currency, date, purchase_date, merchant, created_at)
select t.household_id, t.private_to, t.id, t.file_id, case when f.kind in ('camt053', 'csv') then f.kind else 'statement' end,
       t.amount, t.currency, t.booking_date, t.purchase_date, t.text, f.uploaded_at
from transactions t join files f on f.id = t.file_id
where t.household_id is not null and not exists (select 1 from booking_sources s where s.transaction_id = t.id and s.file_id = t.file_id);

insert into booking_sources (household_id, private_to, transaction_id, file_id, kind, amount, currency, date, merchant, created_at)
select r.household_id, r.private_to, r.transaction_id, r.file_id, 'receipt', -r.total, r.currency, coalesce(r.receipt_date, t.booking_date), r.merchant, r.updated_at
from receipts r join transactions t on t.id = r.transaction_id
where r.status = 'applied' and not exists (select 1 from booking_sources s where s.file_id = r.file_id and s.kind = 'receipt');

-- Confirmations are matched by the server (settle.ts), once for every household that has one.
insert into jobs (kind, payload, household_id)
select 'settle', jsonb_build_object('householdId', p.household_id), p.household_id
from parses p
where p.current and p.summary ->> 'doc' = 'payment_confirmation'
group by p.household_id;

alter table files force row level security;
alter table transactions force row level security;
alter table receipts force row level security;
alter table parses force row level security;

alter table booking_sources enable row level security;
alter table booking_sources force row level security;
alter table event_cards enable row level security;
alter table event_cards force row level security;

-- A booking read from a file is a sighting.
create or replace function booking_source_of_line() returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into public.booking_sources (household_id, private_to, transaction_id, file_id, kind, amount, currency, date, purchase_date, merchant)
  select new.household_id, new.private_to, new.id, new.file_id, case when f.kind in ('camt053', 'csv') then f.kind else 'statement' end,
         new.amount, new.currency, new.booking_date, new.purchase_date, new.text
  from public.files f where f.id = new.file_id and new.household_id is not null;
  return null;
end $$;

-- A statement's row follows the privacy of its booking; an event stays its sender's.
create or replace function booking_source_privacy() returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.booking_sources set private_to = new.private_to where transaction_id = new.id and kind in ('statement', 'camt053', 'csv');
  return null;
end $$;

-- A booking goes: its file sightings go with it, and an event keeps what the person had entered on it
-- until it has a booking again. Every way of deleting a booking passes here.
create or replace function booking_source_gone() returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  data jsonb;
begin
  delete from public.booking_sources where transaction_id = old.id and kind not in ('wallet', 'notification');
  if exists (select 1 from public.booking_sources where transaction_id = old.id) then
    data := jsonb_strip_nulls(jsonb_build_object(
      'category', case when old.category_source = 'user' then old.category_id end,
      'incomes', (select jsonb_agg(r.income_id) from public.reimbursements r where r.expense_id = old.id),
      'expense', (select r.expense_id from public.reimbursements r where r.income_id = old.id),
      'receipt', (select x.id from public.receipts x where x.transaction_id = old.id and x.status = 'applied')));
    update public.booking_sources set kept = coalesce(kept, '{}'::jsonb) || data where transaction_id = old.id and data <> '{}'::jsonb;
  end if;
  return old;
end $$;

-- An applied receipt is a sighting of its booking.
create or replace function booking_source_of_receipt() returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op <> 'INSERT' then
    delete from public.booking_sources where file_id = old.file_id and kind = 'receipt';
  end if;
  if tg_op <> 'DELETE' and new.status = 'applied' and new.transaction_id is not null then
    insert into public.booking_sources (household_id, private_to, transaction_id, file_id, kind, amount, currency, date, merchant)
    select new.household_id, new.private_to, new.transaction_id, new.file_id, 'receipt', -new.total, new.currency, coalesce(new.receipt_date, t.booking_date), new.merchant
    from public.transactions t where t.id = new.transaction_id;
  end if;
  return null;
end $$;

revoke all on function booking_source_of_line(), booking_source_privacy(), booking_source_gone(), booking_source_of_receipt() from public;

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

drop trigger if exists booking_source_of_line on transactions;
create trigger booking_source_of_line after insert on transactions for each row when (new.file_id is not null) execute function booking_source_of_line();
drop trigger if exists booking_source_privacy on transactions;
create trigger booking_source_privacy after update of private_to on transactions for each row when (old.private_to is distinct from new.private_to) execute function booking_source_privacy();
drop trigger if exists booking_source_gone on transactions;
create trigger booking_source_gone before delete on transactions for each row execute function booking_source_gone();
drop trigger if exists booking_source_of_receipt on receipts;
create trigger booking_source_of_receipt after insert or update or delete on receipts for each row execute function booking_source_of_receipt();

-- The device token lookups: each route takes tokens of its own scope only.
create or replace function find_ingest_token(p_hash text)
  returns table (token_id uuid, user_id uuid, household_id uuid) language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$ select t.id, m.user_id, t.household_id
        from public.ingest_tokens t
        join public.memberships m on m.user_id = t.user_id and m.household_id = t.household_id
        where t.token_hash = p_hash and t.revoked_at is null and t.scope = 'upload' $$;

create or replace function find_event_token(p_hash text)
  returns table (token_id uuid, user_id uuid, household_id uuid) language sql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$ select t.id, m.user_id, t.household_id
        from public.ingest_tokens t
        join public.memberships m on m.user_id = t.user_id and m.household_id = t.household_id
        where t.token_hash = p_hash and t.revoked_at is null and t.scope = 'events' $$;
revoke all on function find_event_token(text) from public;

do $$
declare
  mine constant text := 'household_id = app_household()';
  shared constant text := 'household_id = app_household() and (private_to is null or private_to = app_user())';
  personal constant text := 'household_id = app_household() and user_id = app_user()';
  worker constant text := ' and app_user() is null and current_setting(''app.worker'', true) = ''on''';
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter table booking_sources owner to finance_owner;
    alter table event_cards owner to finance_owner;
    alter function booking_source_of_line() owner to finance_owner;
    alter function booking_source_privacy() owner to finance_owner;
    alter function booking_source_gone() owner to finance_owner;
    alter function booking_source_of_receipt() owner to finance_owner;
    alter function find_event_token(text) owner to finance_owner;
    -- FORCE binds the owner, which the triggers run as. Reading the other tables they need is
    -- already allowed to it (owner_read: 010, 013, 024).
    drop policy if exists owner_all on booking_sources;
    create policy owner_all on booking_sources for all to finance_owner using (true) with check (true);
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select, insert, update, delete on booking_sources, event_cards to finance_app;
    grant execute on function find_event_token(text) to finance_app;
    drop policy if exists household on booking_sources;
    execute format('create policy household on booking_sources for all to finance_app using (%s) with check (%s)', shared, shared);
    drop policy if exists worker on booking_sources;
    execute format('create policy worker on booking_sources for all to finance_app using (%s) with check (%s)', mine || worker, mine || worker);
    drop policy if exists household on event_cards;
    execute format('create policy household on event_cards for all to finance_app using (%s) with check (%s)', personal, personal);
    drop policy if exists worker on event_cards;
    execute format('create policy worker on event_cards for all to finance_app using (%s) with check (%s)', mine || worker, mine || worker);
  end if;
end $$;

reset client_min_messages;
