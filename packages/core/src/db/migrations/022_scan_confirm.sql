-- OCR-read statements may book after a person confirms them (RFC 0009).
-- `via_ocr` marks a statement read from a scan: a later text original covering its period replaces
-- it. `ocr_confirmed` is what a person confirmed: `<hash of account, period, balances and
-- lines>:<user id>:<new, if the account number was confirmed as new>`. A reparse books again only
-- while the reading has the same hash.
alter table statements add column if not exists via_ocr boolean not null default false;
alter table files add column if not exists ocr_confirmed text;

-- An original held back by a scan (parses.summary blockedBy / replaces) is read again as soon as the
-- scan's bookings are gone, by whatever path (reparse, replacement, deletion). Checked at commit, so
-- a reparse that books the scan again wakes nothing. Security definer: the held original may be
-- private to somebody else than whoever removed the scan; only the current household is touched.
create or replace function requeue_held() returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if old.household_id = public.app_household()
     and not exists (select from public.statements s where s.file_id = old.file_id and s.via_ocr) then
    insert into public.jobs (kind, payload, household_id)
    select 'parse', jsonb_build_object('fileId', p.file_id), p.household_id
    from public.parses p
    where p.household_id = old.household_id and p.current
      and (coalesce(p.summary -> 'blockedBy', '[]') ? old.file_id::text or coalesce(p.summary -> 'replaces', '[]') ? old.file_id::text)
      and not exists (select from public.jobs j where j.kind = 'parse' and j.status = 'queued' and j.payload ->> 'fileId' = p.file_id::text);
  end if;
  return null;
end $$;
revoke all on function requeue_held() from public;

set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end

drop trigger if exists requeue_held on statements;
create constraint trigger requeue_held after delete on statements deferrable initially deferred
  for each row when (old.via_ocr) execute function requeue_held();

do $$
begin
  if exists (select from pg_roles where rolname = 'finance_owner') then
    alter function requeue_held() owner to finance_owner;
    -- FORCE binds the owner, which requeue_held runs as.
    drop policy if exists owner_requeue on parses;
    create policy owner_requeue on parses for select to finance_owner using (household_id = app_household());
    drop policy if exists owner_requeue on statements;
    create policy owner_requeue on statements for select to finance_owner using (household_id = app_household());
  end if;
end $$;

reset client_min_messages;
