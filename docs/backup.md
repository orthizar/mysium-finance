# Backup and restore

An install is three things, and a backup needs all of them, taken at the same moment:

| What | Where | Lost without it |
|---|---|---|
| Database | the `db` volume | bookings, categories, households, members, upload tokens, the job queue |
| Original documents | the `files` volume, or your S3 bucket | every uploaded file; nothing can be re-parsed |
| Configuration and secrets | `.env`, `compose.yaml`, `compose.override.yaml`, `scripts/postgres-init/` | the settings and versions that fit the data |

Two scripts do it for the example `compose.yaml`: [`scripts/backup.sh`](../scripts/backup.sh) and
[`scripts/restore.sh`](../scripts/restore.sh). Copy them from the repository next to the
`postgres-init` folder. They need `bash`, `tar`, `sha256sum` and Docker Compose on the host, and they
cover installs with the database roles of 0.5.0 and later (for 0.4.0, see
[upgrading.md](upgrading.md)).

## Back up

In the directory that holds `compose.yaml` and `.env`:

```bash
scripts/backup.sh /srv/backups/finance-$(date +%F)
```

It stops `web`, `backend` and `worker` (uploads fail meanwhile), dumps the database with `pg_dump`
as the Postgres superuser, archives the originals (from the volume or the bucket), checks that every
original the database names is in the archive, copies the configuration and starts the services
again. The target directory must not exist yet.

**The directory holds every password and every document, unencrypted.** It is readable by you only.
Encrypt it before it leaves the machine (for example with `restic`, `borg` or `age`), and keep at
least one copy elsewhere. A scheduled backup should alert you when the script exits non-zero.

Not included, because they are not part of the stack: your reverse proxy, your OpenID Connect
provider, a key file you added yourself (`llm_api_key`), and the iOS shortcut file.

## Restore

Restoring goes into a **new, empty install**, with the same versions that made the backup. Upgrade
afterwards, not during.

```bash
mkdir -p finance/scripts && cd finance
B=/srv/backups/finance-2026-01-31
cp "$B/.env" "$B/compose.yaml" .
[ ! -f "$B/compose.override.yaml" ] || cp "$B/compose.override.yaml" .
cp -r "$B/postgres-init" scripts/ && chmod 755 scripts scripts/postgres-init && chmod 644 scripts/postgres-init/*
cp /path/to/restore.sh scripts/
scripts/restore.sh "$B"
docker compose up -d
```

`restore.sh` starts only `db`, where `postgres-init` creates the roles with the passwords in `.env`.
It then restores the dump in one transaction, puts the originals back and checks them. It refuses a
Compose project that already has containers, a database with tables and a non-empty `files` volume.
If it stops halfway, run `docker compose down -v` **in the new install** and start again.

With S3, the bucket must exist. The originals are uploaded to the bucket and prefix named in `.env`;
objects already there are left alone.

### Check the result

- `docker compose ps -a`: `migrate` exited 0 and the other services are up.
- Sign in as each member: transactions, documents, budgets and goals are there, a document opens,
  and nobody sees another household's data or another member's private accounts.
- Upload a document you already had: the answer is "already uploaded" and nothing is booked.
- Check the originals: `docker compose exec db psql -U finance -d finance -c "insert into jobs (kind, payload) values ('scrub', '{}')"`,
  then read the `[scrub]` line in `docker compose logs worker` (`missing` and `corrupt` should be 0;
  it hashes a sample).

### Secrets

The database holds nothing encrypted with a secret from `.env`. What matters:

- `AUTH_SECRET`, `FINANCE_INTERNAL_TOKEN` and the three database passwords may be new. A new
  `AUTH_SECRET` signs everyone out.
- `OIDC_ISSUER` must be the same, and the provider must give your users the same subjects. Users are
  keyed by both: a rebuilt provider with new subjects signs them in to empty households. Back up
  your provider too.
- Upload tokens are stored as hashes in the database and keep working. A token revoked after the
  backup works again: revoke it again.

## Try it before you need it

Restore into a second directory now and then. **Keep the trial away from the live install:**

- Use a directory with another name. Compose names volumes after it, so a directory with the live
  install's name gets the live volumes. Remove or change `COMPOSE_PROJECT_NAME` in the copied `.env`.
- On the same host, give `web` another port in `compose.yaml`.
- With S3, set another `FINANCE_S3_BUCKET` or `FINANCE_S3_PREFIX` **before** restoring. Two
  instances on one store delete each other's originals.
- Set `FINANCE_LLM_PROVIDER=none` and `FINANCE_PRICES_CRYPTO=off` in the copied `.env`, so the trial
  sends nothing out.

Remove it with `docker compose down -v`, in the trial directory only.

## Pitfalls

**An older database with a newer file store.** This happens when you restore only the database, or
keep the bucket. Uploads made after the backup are in the store but unknown to the database: they are
not imported, and you have to upload them again. The weekly scrub counts them as orphans and never
deletes them. Documents deleted after the backup are back in the database; with their original
already gone they show as missing (restoring the archived originals brings the files back too).
Before rolling back, take a backup of the current state so the newer documents are at hand.

**A newer database with an older file store.** Uploads since the store was copied are missing: their
bookings are there, the documents cannot be opened or re-parsed. `backup.sh` avoids this by stopping
the application. If you snapshot volumes or replicate a bucket yourself, stop `backend` and `worker`
first, or at least copy the database **before** the store and expect deletions in between.

**Do not restore into a database you dropped and created by hand.** The owner of the database and the
revoked rights are settings of the database, not part of the dump. The application may seem to work,
and the next upgrade fails with `permission denied for schema public`. Restore into a new install.

**`pg_dump` alone is not the whole database.** Roles and their passwords belong to the Postgres
server, not to the dump: `postgres-init` must be in place before `db` first starts, or `pg_restore`
fails on the missing roles.

**Dump as the superuser.** As `finance_owner`, `pg_dump` fails with `query would be affected by
row-level security policy`. Do not work around it with `--enable-row-security`: that dumps only the
rows the role may see.

**A copy of the `db` volume taken while Postgres runs is not a backup.** Use `pg_dump`, or stop `db`.

**Going back after an upgrade** means restoring the backup made before it: migrations run forward
only. Make that backup with the old `compose.yaml` still in place.
