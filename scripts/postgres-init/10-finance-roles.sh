#!/bin/sh
# Creates the two database roles of RFC 0001 stage 3 the first time the Postgres data directory is
# initialised (the postgres image runs /docker-entrypoint-initdb.d once, on an empty volume). The
# passwords are read from the mounted secret files by psql itself (\set ... `cat file`) and quoted
# by psql (:'var'), so they never appear in a command line or in this file.
#
#   finance_owner  owns the tables; used by the backend's migrations only (DATABASE_MIGRATE_URL)
#   finance_app    the backend and the worker at run time (DATABASE_URL): DML only, no DDL, no BYPASSRLS
#
# An existing install runs the same two statements by hand: docs/architecture.md, "Row-level security".
set -eu

for f in /run/secrets/finance_owner_password /run/secrets/finance_app_password; do
  [ -s "$f" ] || { echo "finance roles: $f is missing or empty (set FINANCE_OWNER_PASSWORD and FINANCE_APP_PASSWORD)" >&2; exit 1; }
done

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\set owner_pw `cat /run/secrets/finance_owner_password`
\set app_pw `cat /run/secrets/finance_app_password`
create role finance_owner login nosuperuser nobypassrls nocreatedb nocreaterole password :'owner_pw';
create role finance_app login nosuperuser nobypassrls nocreatedb nocreaterole password :'app_pw';
select current_database() as db \gset
alter database :"db" owner to finance_owner;
-- Hardening: the application role gets no temporary tables, no objects in the schema and no large objects.
-- Done here, as the superuser: migration 009 runs as finance_owner, who cannot revoke on a schema or
-- a catalog function it does not own. (Postgres 15+ already withholds CREATE on schema public from PUBLIC.)
revoke temporary on database :"db" from public;
revoke create on schema public from public;
revoke execute on function lo_creat(integer), lo_create(oid), lo_import(text), lo_import(text, oid) from public;
-- Safety net for the application role (docs/architecture.md, Row-level security): a transaction stuck
-- idle (a hung handler, a lost client) is ended instead of holding a pooled connection and its locks,
-- and no single statement runs for ever. Requests read their body before their transaction opens
-- and jobs hold none while they work, so a transaction that idles for a minute is a bug, not a slow client.
alter role finance_app set idle_in_transaction_session_timeout = '60s';
alter role finance_app set statement_timeout = '120s';
SQL
