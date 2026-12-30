-- Notifications from banking and TWINT apps (RFC 0010, step 4): one payment is reported up to three
-- times (by the card or TWINT and by Wallet as it happens, by the account days later), so a booking
-- takes one event of each kind, where it took one in all.

-- What a notification reports. Null for a Wallet payment.
alter table booking_sources add column if not exists notice text constraint booking_sources_notice_check check (notice in ('card', 'payment', 'debit', 'credit', 'name', 'card_credit'));

drop index if exists booking_sources_event_key;
create unique index booking_sources_event_key on booking_sources (transaction_id, kind, (coalesce(notice, ''))) where kind in ('wallet', 'notification');
