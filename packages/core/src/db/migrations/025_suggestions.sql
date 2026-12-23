-- Issue #24: what a model suggests, held for a person: a category for one booking, or what a PDF of
-- an unknown layout seems to hold. Nothing reads these rows into bookings or totals. A suggestion is
-- visible exactly as far as what it is about: the policy asks the file's and the booking's own.
create table if not exists suggestions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null constraint suggestions_household_id_fkey references households(id),
  file_id uuid not null constraint suggestions_file_id_fkey references files(id) on delete cascade,
  transaction_id uuid constraint suggestions_transaction_id_fkey references transactions(id) on delete cascade,
  kind text not null constraint suggestions_kind_check check (kind in ('category', 'extraction')),
  data jsonb not null,
  provider text not null,
  model text not null,
  prompt_version text not null,
  created_at timestamptz not null default now(),
  constraint suggestions_target_check check ((kind = 'category') = (transaction_id is not null)),
  constraint suggestions_transaction_key unique (transaction_id)
);
create unique index if not exists suggestions_extraction_key on suggestions (file_id) where kind = 'extraction';
create index if not exists suggestions_household on suggestions (household_id);

alter table suggestions enable row level security;
alter table suggestions force row level security;

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

do $$
declare
  mine constant text := 'household_id = app_household()'
    ' and exists (select 1 from files f where f.id = suggestions.file_id and f.household_id = suggestions.household_id)'
    ' and (transaction_id is null or exists (select 1 from transactions t where t.id = suggestions.transaction_id and t.household_id = suggestions.household_id))';
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter table suggestions owner to finance_owner;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select, insert, update, delete on suggestions to finance_app;
    drop policy if exists household on suggestions;
    execute format('create policy household on suggestions for all to finance_app using (%s) with check (%s)', mine, mine);
  end if;
end $$;

reset client_min_messages;
