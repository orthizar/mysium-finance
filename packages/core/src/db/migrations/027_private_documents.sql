-- Issue #21: health insurer statements and salary certificates are private to their uploader by
-- default. An upload that a parser may claim (PDF, photo) is hidden from the rest of the household
-- ("pending") until it has been read; then it is shared or stays private ("auto"), unless the uploader
-- decides with the switch ("chosen"). Files stored before this have no value and are not touched.
-- Safe to run twice.
set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end
alter table files add column if not exists sharing text;
alter table files drop constraint if exists files_sharing_check;
alter table files add constraint files_sharing_check check (sharing in ('pending', 'auto', 'chosen'));

-- What a parse read is exactly as visible as its file. Restrictive, so it holds on top of the
-- household policy of 009 (and survives 009 being run again).
do $$
begin
  if exists (select from pg_roles where rolname = 'finance_app') then
    drop policy if exists file_visible on parses;
    create policy file_visible on parses as restrictive for all to finance_app
      using (exists (select 1 from files f where f.id = parses.file_id and f.household_id = parses.household_id))
      with check (exists (select 1 from files f where f.id = parses.file_id and f.household_id = parses.household_id));
  end if;
end $$;

reset client_min_messages;
