-- RFC 0012 step 1: an account is one number in one currency (Yuh prints one IBAN for all of its
-- currencies). Every existing account is in francs and gets the default; no amount, dedupe key or
-- user input changes.
-- A booking's currency is NOT always its account's: statement bookings are stored in the account's,
-- but the events API can already write a booking in another currency on a CHF account (a phone
-- payment in EUR on a franc card, listed with held = 'foreign'). Read transactions.currency; never
-- derive it from accounts.currency.
-- Safe to run twice.
set local client_min_messages = warning; -- the drop-if-exists notices; restored at the end
alter table accounts add column if not exists currency text not null default 'CHF';
alter table accounts drop constraint if exists accounts_household_id_number_key;
alter table accounts drop constraint if exists accounts_household_id_number_currency_key;
alter table accounts add constraint accounts_household_id_number_currency_key unique (household_id, number, currency);
reset client_min_messages;
