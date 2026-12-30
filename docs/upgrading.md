# Upgrading

Read the section for your jump, and always back up first. Migrations run forward only: the way back
is restoring the backup. From 0.5.0 on, [backup.md](backup.md) has the commands.

## Revolut crypto export (migration 034)

Upload the export, or press **Read again** on one that is already waiting. Trades priced in dollars
make the rate sync fetch dollar rates (below). An older
image would add dollar fees to francs and cannot show holdings without a value: going back after an
export was imported means restoring the backup.

## Accounts per currency (migration 029)

Once migration 029 has run, an older image can no longer import statements: it expects one account
per number, and the constraint it relies on is gone. Going back means restoring the backup, also
while every account is still in CHF.

## Statements in EUR, USD and GBP are read

camt.053 statements in EUR, USD or GBP are booked, in an account of their own per currency. A CSV
mapping can name its export's currency and where the file states it (Settings, CSV mappings; a file
whose currency is in doubt waits until you pick the mapping on upload), Yuh statements are booked in each of
their currencies, and a confirmed scan can book in any of the four. Parser versions change with this:
a foreign statement that waits in review needs no new upload, open it and press **Read again**. Do the
same for a Yuh overview that is already imported: only its francs were booked, and reading it again
adds its other currencies.

Once a foreign statement is booked, an older image would add its amounts to francs, so this is a
breaking upgrade: going back means restoring the backup.

## CSV export has three amount columns

The bookings export now ends in `Amount,Currency,Amount CHF` (the last one empty without a rate).
A spreadsheet that read `Amount CHF` as the sixth column reads the booking's own amount there now.

## Exchange rates are fetched by default

From the release that adds exchange rates (RFC 0012), the worker makes a new outbound request: while
there is money in a currency other than CHF, it asks `https://api.frankfurter.dev` once a day, and
after an import with older dates, for daily reference rates. The request carries a currency, a date
range and the rate source, no amounts, accounts or identifiers. Set `FX_SYNC=off` in `.env` to stop
it (entered rates still apply), or `FX_API_URL` to use a self-hosted instance
(`lineofflight/frankfurter`, port 8080). With your own `compose.yaml`, pass the three `FX_*`
settings to `backend` and `worker`.

## From 0.4.0

The first release after 0.4.0 adds two database roles, row-level security (migrations 008 to 010) and further migrations up to 024,
and a one-shot `migrate` service. You do the steps below once. Later starts need only
`docker compose pull && docker compose up -d`.

This needs that release's images: the 0.4.0 images have no `migrate` command. Run everything in
the directory that holds `compose.yaml` and `.env`, in `bash`. The commands assume the database and
superuser are both `finance`, as in the example `compose.yaml`; change them if yours differ, and
merge your own edits (ports, volumes) into the new file.

### 1. Back up, with the OLD `compose.yaml` still in place

```bash
cp compose.yaml compose.yaml.0.4.0
docker compose exec -T db pg_dump -U finance -d finance -Fc > finance-0.4.0.dump
docker compose run --rm --no-deps -T --entrypoint tar backend -C /data/files -czf - . > files-0.4.0.tgz
```

### 2. Stop the backend and the worker

```bash
docker compose stop backend worker
```

Leave `db` running.

### 3. Create the two roles and hand the database over

```bash
FINANCE_OWNER_PASSWORD=$(openssl rand -hex 24); FINANCE_APP_PASSWORD=$(openssl rand -hex 24)
printf '\nFINANCE_OWNER_PASSWORD=%s\nFINANCE_APP_PASSWORD=%s\n' "$FINANCE_OWNER_PASSWORD" "$FINANCE_APP_PASSWORD" >> .env
docker compose exec -T db psql -U finance -d finance -v ON_ERROR_STOP=1 \
  -v owner_pw="$FINANCE_OWNER_PASSWORD" -v app_pw="$FINANCE_APP_PASSWORD" <<'SQL'
create role finance_owner login nosuperuser nobypassrls nocreatedb nocreaterole password :'owner_pw';
create role finance_app   login nosuperuser nobypassrls nocreatedb nocreaterole password :'app_pw';
alter database finance owner to finance_owner;                 -- your database name
revoke temporary on database finance from public;               -- no temporary tables for the application
revoke create on schema public from public;
revoke execute on function lo_creat(integer), lo_create(oid), lo_import(text), lo_import(text, oid) from public;
alter role finance_app set idle_in_transaction_session_timeout = '60s';
alter role finance_app set statement_timeout = '120s';
SQL
```

These are the statements the init script runs on a new install. The revokes are done here, as the
superuser, because migration 009 runs as `finance_owner` and cannot do them. With `psql -v` the
passwords are visible in the process list for a moment, so run this on a host you trust.

### 4. Install the new files and migrate once, as the old superuser

Take **both** `compose.yaml` and `scripts/postgres-init/10-finance-roles.sh` from the release tag
and put them at the same relative paths. The script does not run on your existing volume, but
`compose.yaml` mounts its directory: if it is missing, Docker creates an empty, root-owned
`scripts/` in its place.

Then run the migrations with your `POSTGRES_PASSWORD` (percent-encode special characters; it is
not written to `.env`):

```bash
docker compose pull
read -rs -p 'Postgres superuser password: ' PGPW; echo
docker compose run --rm -e DATABASE_MIGRATE_URL="postgres://finance:${PGPW}@db:5432/finance" migrate
unset PGPW
```

This recreates the `db` container (its configuration changed; the data volume stays). PostgreSQL
`NOTICE` objects in the output are normal. It is done when it prints `[migrate] done` and exits 0.
Do not skip it: `docker compose up -d` alone runs `migrate` as `finance_owner`, which does not own
the tables yet and fails with `permission denied for table schema_migrations`. Nothing is changed
by that failure; run this step and go on.

### 5. Start

```bash
docker compose up -d
```

### Check

- `docker compose ps -a`: `migrate` exited 0, `backend`, `worker`, `web` and `db` are up.
- Sign in with each user: transactions, documents, budgets and goals are as before. Upload tokens
  keep working.
- Uploading a document again answers "already uploaded" and books nothing.

Documents now show their parser as **(outdated)**: parser ids and versions changed (migration 011).
Nothing needs to be done. Re-parsing is safe: it replaces a document's bookings and puts the
categories you set by hand and the payback links back on them. Where a booking cannot be told apart
from another one, what you entered is held until a later parse can place it.

### Going back to 0.4.0

The old version cannot run on the migrated database, so restore the backup. Anything entered or
uploaded since step 1 is lost.

```bash
docker compose down
cp compose.yaml.0.4.0 compose.yaml
docker compose up -d db
until docker compose exec -T db pg_isready -h 127.0.0.1 -U finance; do sleep 1; done
docker compose exec -T db psql -U finance -d postgres -v ON_ERROR_STOP=1 \
  -c 'drop database finance with (force)' -c 'create database finance'
docker compose exec -T db pg_restore -U finance -d finance --exit-on-error < finance-0.4.0.dump
docker compose up -d
```

The upgrade does not change stored files, so the `files` volume stays as it is;
`files-0.4.0.tgz` is for the case that the volume itself is lost. The two roles stay in the
cluster and do no harm; skip the `create role` lines if you upgrade again.

## Uploads fail with `EACCES`

Server images up to 0.4.0 did not create `/data/files`, so a new `files` volume belonged to root
and the application (user 99) could not write to it: every upload answered 500. Newer images fix
this for empty volumes. For a volume that already has this problem:

```bash
docker compose run --rm --no-deps --user root --entrypoint chown backend -R 99:100 /data/files
```
