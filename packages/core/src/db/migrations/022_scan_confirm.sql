-- OCR-read statements may book after a person confirms them (RFC 0009).
-- `via_ocr` marks a statement read from a scan: a later text original covering its period replaces
-- it. `ocr_confirmed` is what a person confirmed: `<hash of account, period, balances and
-- lines>:<user id>:<new, if the account number was confirmed as new>`. A reparse books again only
-- while the reading has the same hash.
alter table statements add column if not exists via_ocr boolean not null default false;
alter table files add column if not exists ocr_confirmed text;
