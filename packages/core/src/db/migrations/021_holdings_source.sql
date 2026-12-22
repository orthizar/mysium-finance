-- An e-tax statement's holdings are stored beside a bank's own, never instead of them: `source`
-- keeps the two apart, and packages/server/src/holdings.ts counts one when reading.
-- Row-level security is per table and the table grants cover new columns.
alter table holdings add column if not exists source text not null default 'statement';--> statement-breakpoint
alter table holdings drop constraint if exists holdings_source_check;--> statement-breakpoint
alter table holdings add constraint holdings_source_check check (source in ('statement', 'tax'));--> statement-breakpoint
drop index if exists holdings_depot_key;--> statement-breakpoint
create unique index if not exists holdings_depot_key on holdings (household_id, as_of, isin, account, source) where account is not null;
