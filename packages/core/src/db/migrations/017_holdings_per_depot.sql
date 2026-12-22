-- Holdings were unique per household, date and ISIN, so the same security in a second depot was
-- dropped. The depot number now separates them; rows without one are compared by content in
-- parse-job.ts. Existing rows keep a null account. Row-level security (009, 010) is per table and
-- its grants cover new columns, so nothing changes there.
ALTER TABLE "holdings" DROP CONSTRAINT "holdings_household_id_as_of_isin_key";--> statement-breakpoint
alter table holdings add column if not exists account text;--> statement-breakpoint
CREATE UNIQUE INDEX "holdings_depot_key" ON "holdings" ("household_id","as_of","isin","account") WHERE "account" is not null;--> statement-breakpoint
CREATE INDEX "holdings_position" ON "holdings" ("household_id","as_of","isin");
--> statement-breakpoint
-- Read holdings statements again: that fills the depot number and restores dropped positions.
-- A reparse replaces only its own file's rows, and keeps them when the stored file cannot be read.
-- As in 011: forced row-level security would hide every parse from the owner, then is restored.
alter table parses no force row level security;
--> statement-breakpoint
insert into jobs (kind, payload, household_id)
select 'parse', jsonb_build_object('fileId', p.file_id), p.household_id
from parses p
where p.current and p.summary->>'doc' = 'dep_holdings';
--> statement-breakpoint
alter table parses force row level security;
