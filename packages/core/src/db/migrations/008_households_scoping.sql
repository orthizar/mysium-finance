-- RFC 0001 stage 2: households and private_to become the only scoping. Run after stopping the old
-- backend and worker: they still write rows tagged only with `owner`, which this migration tags and
-- then refuses to leave untagged (NOT NULL). The migration runner applies it in one transaction, so
-- it either fully applies or not at all. Every statement is guarded, so running it twice is a no-op.
--
-- Row-level security, the finance_app role and the sharing UI are later stages. `owner` columns stay,
-- nullable and unused, until a later release drops them.

alter table categories add column if not exists household_id uuid constraint categories_household_id_fkey references households(id);
alter table fees add column if not exists private_to uuid constraint fees_private_to_fkey references users(id);
-- Who uploaded a file (legacy files stay null): only the uploader may feed a file into their own private account.
alter table files add column if not exists uploaded_by uuid constraint files_uploaded_by_fkey references users(id);

-- (a) Re-run the stage-1 backfill: an older backend may have written rows (or created owners) since 007.
do $$
declare
  o text;
  uid uuid;
  hid uuid;
begin
  for o in
    select owner from (
      select owner from files
      union select owner from accounts
      union select owner from statements
      union select owner from transactions
      union select owner from trades
      union select owner from holdings
      union select owner from rules
      union select owner from budgets
      union select owner from goals
      union select owner from reimbursements
      union select owner from settings
      union select owner from ingest_tokens
      union select owner from fees
      union select owner from categories where owner <> '*'
    ) owners
    where owner is not null and owner not in (select legacy_owner from households where legacy_owner is not null)
    order by owner
  loop
    insert into users (username) values (o) returning id into uid;
    insert into households (name, legacy_owner) values (o, o) returning id into hid;
    insert into memberships (household_id, user_id, role) values (hid, uid, 'admin');
  end loop;
end $$;

update files x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update accounts x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update statements x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update transactions x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update trades x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update holdings x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update rules x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update budgets x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update goals x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update reimbursements x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update settings x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update ingest_tokens x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
update fees x set household_id = h.id from households h where h.legacy_owner = x.owner and x.household_id is null;
-- (b) Custom categories belong to their household; the preset (owner '*') stays null.
update categories x set household_id = h.id from households h where h.legacy_owner = x.owner and x.owner <> '*' and x.household_id is null;
update parses x set household_id = f.household_id from files f where f.id = x.file_id and x.household_id is null;
update jobs x set household_id = f.household_id from files f where x.payload->>'fileId' = f.id::text and x.household_id is null;
update jobs x set household_id = h.id from households h where x.payload->>'owner' = h.legacy_owner and x.household_id is null;
-- An evidence document's fees are private when its file is.
update fees x set private_to = f.private_to from files f where f.id = x.file_id and x.private_to is null and f.private_to is not null;
-- An ingest token acts as the household's admin until tokens are issued per person.
update ingest_tokens x set user_id = m.user_id from memberships m
  where m.household_id = x.household_id and m.role = 'admin' and x.user_id is null;

-- (c) household_id is mandatory on every data table (jobs stay nullable: a job may be system-wide).
alter table files alter column household_id set not null;
alter table accounts alter column household_id set not null;
alter table statements alter column household_id set not null;
alter table transactions alter column household_id set not null;
alter table trades alter column household_id set not null;
alter table holdings alter column household_id set not null;
alter table rules alter column household_id set not null;
alter table budgets alter column household_id set not null;
alter table goals alter column household_id set not null;
alter table reimbursements alter column household_id set not null;
alter table settings alter column household_id set not null;
alter table ingest_tokens alter column household_id set not null;
alter table parses alter column household_id set not null;
alter table fees alter column household_id set not null;

-- (d) Unique keys and indexes move from owner to household_id.
alter table files drop constraint if exists files_owner_sha256_key;
alter table files drop constraint if exists files_household_id_sha256_key;
alter table files add constraint files_household_id_sha256_key unique (household_id, sha256);

alter table accounts drop constraint if exists accounts_owner_number_key;
alter table accounts drop constraint if exists accounts_household_id_number_key;
alter table accounts add constraint accounts_household_id_number_key unique (household_id, number);

alter table transactions drop constraint if exists transactions_owner_dedupe_key_key;
alter table transactions drop constraint if exists transactions_household_id_dedupe_key_key;
alter table transactions add constraint transactions_household_id_dedupe_key_key unique (household_id, dedupe_key);
drop index if exists transactions_date;
create index if not exists transactions_date on transactions (household_id, booking_date desc);
drop index if exists transactions_category;
create index if not exists transactions_category on transactions (household_id, category_id);

alter table trades drop constraint if exists trades_owner_dedupe_key_key;
alter table trades drop constraint if exists trades_household_id_dedupe_key_key;
alter table trades add constraint trades_household_id_dedupe_key_key unique (household_id, dedupe_key);
drop index if exists trades_isin;
create index if not exists trades_isin on trades (household_id, isin, trade_date);

alter table holdings drop constraint if exists holdings_owner_as_of_isin_key;
alter table holdings drop constraint if exists holdings_household_id_as_of_isin_key;
alter table holdings add constraint holdings_household_id_as_of_isin_key unique (household_id, as_of, isin);

alter table rules drop constraint if exists rules_owner_field_pattern_key;
alter table rules drop constraint if exists rules_household_id_field_pattern_key;
alter table rules add constraint rules_household_id_field_pattern_key unique (household_id, field, pattern);

alter table fees drop constraint if exists fees_owner_dedupe_key_key;
alter table fees drop constraint if exists fees_household_id_dedupe_key_key;
alter table fees add constraint fees_household_id_dedupe_key_key unique (household_id, dedupe_key);
drop index if exists fees_owner_date;
create index if not exists fees_household_date on fees (household_id, fee_date);

-- budgets: one limit per household and category.
alter table budgets drop constraint if exists budgets_pkey;
alter table budgets add constraint budgets_pkey primary key (household_id, category_id);

-- settings: one household value per key, and one personal value per user and key.
alter table settings drop constraint if exists settings_pkey;
create unique index if not exists settings_household_key on settings (household_id, key) where user_id is null;
create unique index if not exists settings_household_user_key on settings (household_id, user_id, key) where user_id is not null;

drop index if exists ingest_tokens_owner;
create index if not exists ingest_tokens_household on ingest_tokens (household_id);

-- (e) `owner` is no longer read or written; the columns stay, nullable, until a later release.
alter table files alter column owner drop not null;
alter table accounts alter column owner drop not null;
alter table statements alter column owner drop not null;
alter table transactions alter column owner drop not null;
alter table trades alter column owner drop not null;
alter table holdings alter column owner drop not null;
alter table rules alter column owner drop not null;
alter table budgets alter column owner drop not null;
alter table goals alter column owner drop not null;
alter table reimbursements alter column owner drop not null;
alter table settings alter column owner drop not null;
alter table ingest_tokens alter column owner drop not null;
alter table fees alter column owner drop not null;
alter table categories alter column owner drop not null;
alter table categories alter column owner drop default;
