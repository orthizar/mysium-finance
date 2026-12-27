-- Issue #235: foreign card purchases were named after their "BETRAG IN KONTOWÄHRUNG" line. The
-- merchant is the line after "KARTEN NR.", without its country code; rows without it stay as they are.
-- The merchant key and the category are derived in code, so each affected household gets a
-- categorise job (RLS does not cover jobs). FORCE would hide the rows from the owner.
alter table transactions no force row level security;

insert into jobs (kind, payload, household_id)
select distinct 'categorise', jsonb_build_object('householdId', household_id), household_id
from transactions
where household_id is not null and counterparty like 'BETRAG IN KONTOWÄHRUNG%';

update transactions t
set counterparty = n.name
from (
  select c.id,
    btrim(regexp_replace(regexp_replace(btrim(c.details[c.card + 1]), '\s+\((CH|DE|FR|IT|AT)\)$', '', 'i'), '\s{2,}', ' ', 'g')) as name
  from (
    select id, details,
      (select min(l.n) from unnest(details) with ordinality as l(line, n) where btrim(l.line) ilike 'KARTEN NR.%')::int as card
    from transactions
    where counterparty like 'BETRAG IN KONTOWÄHRUNG%'
  ) c
) n
where t.id = n.id and n.name <> '';

alter table transactions force row level security;
