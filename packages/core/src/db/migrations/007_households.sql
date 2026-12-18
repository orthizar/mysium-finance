-- RFC 0001 stage 1: identities, households and memberships exist and every row is tagged with its
-- household. Nothing changes for the user: queries still filter by `owner`, and household_id stays
-- nullable (NOT NULL, the unique-key swap and row-level security are the next migration).
-- Safe to run twice: every statement is guarded, and the backfill only touches what is missing.

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  oidc_issuer text,
  oidc_subject text,
  username text not null,
  display_name text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  constraint users_oidc_issuer_oidc_subject_key unique (oidc_issuer, oidc_subject)
);

-- legacy_owner is transitional: the old `owner` string of a migrated household (the new household's
-- username at creation otherwise). It keeps a renamed IdP username on the same data, and is
-- dropped together with `owner`.
create table if not exists households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  legacy_owner text,
  constraint households_legacy_owner_key unique (legacy_owner)
);

create table if not exists memberships (
  household_id uuid not null,
  user_id uuid not null,
  role text not null,
  constraint memberships_pkey primary key (household_id, user_id),
  constraint memberships_household_id_fkey foreign key (household_id) references households(id) on delete cascade,
  constraint memberships_user_id_fkey foreign key (user_id) references users(id) on delete cascade,
  constraint memberships_role_check check (role in ('admin', 'member'))
);

alter table files add column if not exists household_id uuid constraint files_household_id_fkey references households(id);
alter table files add column if not exists private_to uuid constraint files_private_to_fkey references users(id);
alter table accounts add column if not exists household_id uuid constraint accounts_household_id_fkey references households(id);
alter table accounts add column if not exists private_to uuid constraint accounts_private_to_fkey references users(id);
alter table statements add column if not exists household_id uuid constraint statements_household_id_fkey references households(id);
alter table statements add column if not exists private_to uuid constraint statements_private_to_fkey references users(id);
alter table transactions add column if not exists household_id uuid constraint transactions_household_id_fkey references households(id);
alter table transactions add column if not exists private_to uuid constraint transactions_private_to_fkey references users(id);
alter table trades add column if not exists household_id uuid constraint trades_household_id_fkey references households(id);
alter table trades add column if not exists private_to uuid constraint trades_private_to_fkey references users(id);
alter table holdings add column if not exists household_id uuid constraint holdings_household_id_fkey references households(id);
alter table holdings add column if not exists private_to uuid constraint holdings_private_to_fkey references users(id);
alter table rules add column if not exists household_id uuid constraint rules_household_id_fkey references households(id);
alter table budgets add column if not exists household_id uuid constraint budgets_household_id_fkey references households(id);
alter table goals add column if not exists household_id uuid constraint goals_household_id_fkey references households(id);
alter table reimbursements add column if not exists household_id uuid constraint reimbursements_household_id_fkey references households(id);
alter table settings add column if not exists household_id uuid constraint settings_household_id_fkey references households(id);
alter table settings add column if not exists user_id uuid constraint settings_user_id_fkey references users(id);
alter table ingest_tokens add column if not exists household_id uuid constraint ingest_tokens_household_id_fkey references households(id);
alter table ingest_tokens add column if not exists user_id uuid constraint ingest_tokens_user_id_fkey references users(id);
alter table parses add column if not exists household_id uuid constraint parses_household_id_fkey references households(id);
alter table fees add column if not exists household_id uuid constraint fees_household_id_fkey references households(id);
alter table jobs add column if not exists household_id uuid constraint jobs_household_id_fkey references households(id);

-- stage 2 must re-run this backfill before enforcing NOT NULL (an older backend may insert untagged rows while it is still running).
-- Backfill: one unclaimed user (no issuer or subject yet), one household and one admin membership
-- per distinct owner. The first sign-in of the matching person claims the user (packages/server/src/identity.ts).
do $$
declare
  o text;
  uid uuid;
  hid uuid;
begin
  for o in
    select owner from (
      select owner from files
      union
      select owner from accounts
      union
      select owner from statements
      union
      select owner from transactions
      union
      select owner from trades
      union
      select owner from holdings
      union
      select owner from rules
      union
      select owner from budgets
      union
      select owner from goals
      union
      select owner from reimbursements
      union
      select owner from settings
      union
      select owner from ingest_tokens
      union
      select owner from fees
    ) owners
    where owner not in (select legacy_owner from households where legacy_owner is not null)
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
update parses x set household_id = f.household_id from files f where f.id = x.file_id and x.household_id is null;
update jobs x set household_id = f.household_id from files f where x.payload->>'fileId' = f.id::text and x.household_id is null;
update jobs x set household_id = h.id from households h where x.payload->>'owner' = h.legacy_owner and x.household_id is null;

-- An ingest token acts as the household's admin until tokens are issued per person.
update ingest_tokens x set user_id = m.user_id from memberships m
  where m.household_id = x.household_id and m.role = 'admin' and x.user_id is null;
