-- What a person entered about a booking (a hand-set category, a payback link) while a re-parse
-- replaces the bookings, and for as long as no new booking can be told to be the same one
-- (packages/server/src/keep-user-data.ts). It holds booking texts, private ones included, so only
-- the worker may read or write it; deleting a file removes its rows.
create table if not exists reparse_carry (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null constraint reparse_carry_household_id_fkey references households(id),
  file_id uuid not null constraint reparse_carry_file_id_fkey references files(id) on delete cascade,
  other_file_id uuid constraint reparse_carry_other_file_id_fkey references files(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists reparse_carry_household on reparse_carry (household_id);

alter table reparse_carry enable row level security;
alter table reparse_carry force row level security;

set local client_min_messages = warning; -- the drop-if-exists notice; restored at the end

do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter table reparse_carry owner to finance_owner;
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select, insert, update, delete on reparse_carry to finance_app;
    drop policy if exists worker on reparse_carry;
    create policy worker on reparse_carry for all to finance_app
      using (household_id = app_household() and app_user() is null and current_setting('app.worker', true) = 'on')
      with check (household_id = app_household() and app_user() is null and current_setting('app.worker', true) = 'on');
  end if;
end $$;

reset client_min_messages;
