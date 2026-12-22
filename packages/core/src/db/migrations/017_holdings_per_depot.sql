-- Holdings were unique per household, date and ISIN, trades and fees per household and content key,
-- so the same row from a second depot was dropped. The depot number now separates them; rows without
-- one are compared by content in parse-job.ts. Existing holdings and trades keep a null account.
-- Row-level security (009, 010) is per table and its grants cover new columns, so nothing changes there.
alter table holdings drop constraint if exists holdings_household_id_as_of_isin_key;--> statement-breakpoint
alter table holdings add column if not exists account text;--> statement-breakpoint
create unique index if not exists holdings_depot_key on holdings (household_id, as_of, isin, account) where account is not null;--> statement-breakpoint
create index if not exists holdings_position on holdings (household_id, as_of, isin);
--> statement-breakpoint
alter table trades drop constraint if exists trades_household_id_dedupe_key_key;
--> statement-breakpoint
alter table trades add column if not exists account text;
--> statement-breakpoint
create unique index if not exists trades_depot_key on trades (household_id, dedupe_key, account) where account is not null;
--> statement-breakpoint
create index if not exists trades_dedupe on trades (household_id, dedupe_key);
--> statement-breakpoint
alter table fees drop constraint if exists fees_household_id_dedupe_key_key;
--> statement-breakpoint
create unique index if not exists fees_depot_key on fees (household_id, dedupe_key) where account is not null;
--> statement-breakpoint
create index if not exists fees_dedupe on fees (household_id, dedupe_key);
--> statement-breakpoint
-- Read fund documents again: that fills the depot number and restores dropped rows.
-- A reparse replaces only its own file's rows, and keeps them when the stored file cannot be read.
-- As in 011: forced row-level security would hide every parse from the owner, then is restored.
alter table parses no force row level security;
--> statement-breakpoint
-- Twice, in this order: in the first pass a second depot may meet a row that has no number yet and is
-- skipped; the second pass stores it. The worker takes jobs by id.
insert into jobs (kind, payload, household_id)
select 'parse', jsonb_build_object('fileId', p.file_id), p.household_id
from parses p cross join generate_series(1, 2) as pass
where p.current and p.summary->>'doc' in ('dep_holdings', 'dep_buy', 'dep_reinvest', 'dep_distribution', 'dep_fee')
  and not exists (select 1 from jobs j where j.kind = 'parse' and j.status = 'queued' and j.payload->>'fileId' = p.file_id::text)
order by pass, p.file_id;
--> statement-breakpoint
alter table parses force row level security;
