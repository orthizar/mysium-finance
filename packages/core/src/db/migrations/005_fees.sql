-- Fee ledger for investments. Rows come from fund documents (evidence), never
-- from bookings: the cash side of every fee is already in the account
-- statement, so these rows are reporting detail and are never summed with it.
-- Amounts are positive integer Rappen. Fund documents carry no depot number we
-- can read reliably, so fees are not assigned to an account or depot.
-- dedupe_key is the trade's dedupe_key plus '|' and the kind (see
-- packages/server/src/fee-key.ts), so the same document in two files counts once.
create table if not exists fees (
  id uuid primary key default gen_random_uuid(),
  owner text not null,
  file_id uuid not null references files(id) on delete cascade,
  kind text not null check (kind in ('commission', 'custody')),
  fee_date date not null,
  isin text,
  amount bigint not null check (amount > 0),
  dedupe_key text not null,
  unique (owner, dedupe_key)
);
create index if not exists fees_owner_date on fees (owner, fee_date);
