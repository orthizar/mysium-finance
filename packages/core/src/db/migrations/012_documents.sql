-- RFC 0004: one ingest path for every document. Where a file came from, what detection said about it
-- and where it stands. Columns only, on `files`: the grants and row-level security policies of 009 and
-- 010 are per table and already cover them. Safe to run twice.
--
-- state: queued (waiting for the parse job), parsed (reconciled), review (needs a look), unrecognised
-- (no parser claims it), held (waiting for a parser or capability), archived (kept as a document).

alter table files add column if not exists source text not null default 'web'
  constraint files_source_check check (source in ('web', 'share', 'zip'));
alter table files add column if not exists hint text;
alter table files add column if not exists doc_type text; -- the parser id ('postfinance.rep'), or null
alter table files add column if not exists detection jsonb; -- [{ parser, confidence, reason }]
alter table files add column if not exists state text not null default 'queued'
  constraint files_state_check check (state in ('queued', 'parsed', 'review', 'unrecognised', 'held', 'archived'));

-- 009 forces row-level security on the owner too, which would make the backfill touch no rows.
alter table files no force row level security;
alter table parses no force row level security;

update files set doc_type = case kind when 'lohnausweis' then 'ch.lohnausweis' else 'postfinance.' || kind end
  where doc_type is null and kind in ('rep', 'kk', 'kk_interest', 'dep', 'tax', 'cre', 'lohnausweis');

update files f set state = case when p.status = 'ok' then 'parsed' when f.mime like 'image/%' then 'unrecognised' else 'review' end
  from parses p where p.file_id = f.id and p.current and f.state = 'queued';

-- Images are parsed once more, so each one shows up in the review inbox with the current rules.
insert into jobs (kind, payload, household_id)
  select 'parse', jsonb_build_object('fileId', f.id), f.household_id from files f
  where f.mime like 'image/%'
    and not exists (select 1 from jobs j where j.kind = 'parse' and j.status in ('queued', 'running') and j.payload->>'fileId' = f.id::text);

alter table files force row level security;
alter table parses force row level security;
