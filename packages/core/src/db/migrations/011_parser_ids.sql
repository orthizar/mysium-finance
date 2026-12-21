-- RFC 0005: parses.parser holds the parser's id instead of the file kind. Rows without a parser
-- plug-in (camt053, csv, csv:<mapping>, unknown, receipt) keep their value. parser_version is left
-- alone: it no longer matches the per-parser hash, so these parses show as outdated, as they would
-- after any parser change.
-- 009 forces row-level security on the owner too, which would make this update touch no rows.
alter table parses no force row level security;
update parses set parser = case parser when 'lohnausweis' then 'ch.lohnausweis' else 'postfinance.' || parser end
  where parser in ('rep', 'kk', 'kk_interest', 'dep', 'tax', 'cre', 'lohnausweis');
alter table parses force row level security;
