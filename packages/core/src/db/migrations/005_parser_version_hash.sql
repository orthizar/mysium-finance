-- The parser version is a hash of the parser sources now, not a hand-bumped integer.
-- Existing rows keep their number as text; they differ from every hash, so they show as outdated.
alter table parses alter column parser_version type text using parser_version::text;
