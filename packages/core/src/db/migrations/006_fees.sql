-- Fee ledger for investments. Rows come from fund documents (evidence), never
-- from bookings: the cash side of every fee is already in the account
-- statement, so these rows are reporting detail and are never summed with it.
-- Amounts are positive integer Rappen. account is the depot number when the
-- document prints one, otherwise null.
-- dedupe_key is `<trade key>|<account>|<kind>|<seq>` (see packages/server/src/fee-key.ts):
-- the same document in two files counts once, two fees of one document stay apart.
create table if not exists fees (
  id uuid primary key default gen_random_uuid(),
  owner text not null,
  file_id uuid not null references files(id) on delete cascade,
  kind text not null check (kind in ('commission', 'custody')),
  fee_date date not null,
  isin text,
  account text,
  amount bigint not null check (amount > 0),
  dedupe_key text not null,
  unique (owner, dedupe_key)
);
create index if not exists fees_owner_date on fees (owner, fee_date);

-- Backfill from trades already stored, with the same rules as the parse job
-- (feesOf; no account, seq 0): a custody-fee document's gross, a buy's or reinvestment's commission,
-- and only from files whose current parse reconciled.
insert into fees (owner, file_id, kind, fee_date, isin, amount, dedupe_key)
select t.owner, t.file_id,
       case when t.kind = 'fee' then 'custody' else 'commission' end,
       t.trade_date,
       case when t.kind = 'fee' then null else t.isin end,
       case when t.kind = 'fee' then t.gross else t.commission end,
       t.dedupe_key || '||' || case when t.kind = 'fee' then 'custody' else 'commission' end || '|0'
from trades t
where ((t.kind = 'fee' and t.gross > 0) or (t.kind <> 'fee' and t.commission > 0))
  and exists (select 1 from parses p where p.file_id = t.file_id and p.current and p.status = 'ok')
on conflict (owner, dedupe_key) do nothing;
