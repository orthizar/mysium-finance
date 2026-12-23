-- What a person entered about a booking (a hand-set category, a payback link) while a re-parse
-- replaces the bookings, and for as long as no new booking can be told to be the same one
-- (packages/server/src/keep-user-data.ts). It holds booking texts, private ones included, so only
-- the worker may read or write it; deleting a file removes its rows. A member who labels or pairs a
-- booking makes what is held for it stale: forget_held drops it without letting them read the table.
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

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

-- p_side is the part of `data` naming the booking ('booking' or 'income'). Only the caller's household,
-- and nothing private to somebody else. Held under the dedupe key p_key, or for the same file,
-- account, date and amount unless it carries the text of another current booking there (p_others).
create or replace function forget_held(p_side text, p_file uuid, p_account text, p_date text, p_amount text, p_key text, p_others text[])
  returns void language sql security definer set search_path = pg_catalog, public, pg_temp
  as $$
  delete from public.reparse_carry c
  where c.household_id = public.app_household()
    and p_side in ('booking', 'income')
    and c.data -> p_side is not null
    and (c.data -> p_side ->> 'privateTo' is null or c.data -> p_side ->> 'privateTo' = public.app_user()::text)
    and (c.data -> p_side ->> 'key' = p_key
      or (c.data -> p_side ->> 'file' = p_file::text and c.data -> p_side ->> 'account' = p_account
        and c.data -> p_side ->> 'date' = p_date and c.data -> p_side ->> 'amount' = p_amount
        and not (c.data -> p_side ->> 'text' = any (p_others))))
  $$;
revoke all on function forget_held(text, uuid, text, text, text, text, text[]) from public;

do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter table reparse_carry owner to finance_owner;
    alter function forget_held(text, uuid, text, text, text, text, text[]) owner to finance_owner;
    -- FORCE binds the owner, which forget_held runs as.
    drop policy if exists owner_forget on reparse_carry;
    create policy owner_forget on reparse_carry for all to finance_owner using (household_id = app_household()) with check (household_id = app_household());
  end if;
  if exists (select from pg_roles where rolname = 'finance_app') then
    grant select, insert, update, delete on reparse_carry to finance_app;
    grant execute on function forget_held(text, uuid, text, text, text, text, text[]) to finance_app;
    drop policy if exists worker on reparse_carry;
    create policy worker on reparse_carry for all to finance_app
      using (household_id = app_household() and app_user() is null and current_setting('app.worker', true) = 'on')
      with check (household_id = app_household() and app_user() is null and current_setting('app.worker', true) = 'on');
  end if;
end $$;

reset client_min_messages;
