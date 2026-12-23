-- Depots a member assigned to fees whose document prints none: {fee dedupe_key: depot number}.
-- On the file, not on `fees`: a re-parse deletes and rewrites those rows, and may write none for a
-- while. Row-level security and private_to of `files` apply.
alter table files add column if not exists fee_depots jsonb not null default '{}';
