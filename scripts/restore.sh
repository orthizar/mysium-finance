#!/usr/bin/env bash
# Restore a scripts/backup.sh backup into a NEW install (docs/backup.md). Run in a directory that
# holds the backup's compose.yaml, .env and scripts/postgres-init, and has no data yet:
#   scripts/restore.sh BACKUP_DIR
# It refuses a database with tables or a non-empty files volume, and leaves only `db` running.
set -euo pipefail
backup=$(cd "${1:?usage: scripts/restore.sh BACKUP_DIR}" && pwd)
[ -f compose.yaml ] && [ -f .env ] || { echo "run this in the directory that holds compose.yaml and .env" >&2; exit 1; }
(cd "$backup" && sha256sum --quiet -c SHA256SUMS)

echo "restoring into Compose project: $(docker compose config 2>/dev/null | sed -n 's/^name: //p')"
[ -z "$(docker compose ps -aq db migrate backend worker web)" ] ||
  { echo "refusing: this Compose project already has containers. Is it your running install? See docs/backup.md." >&2; exit 1; }
docker compose up -d --wait db
db() { docker compose exec -T db sh -c "$1"; }
sql() { db "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ON_ERROR_STOP=1 -Atc \"$1\""; }
# The healthcheck can pass on the temporary server that runs the init scripts; wait for the real one.
for _ in $(seq 1 60); do
  if db 'pg_isready -q -h 127.0.0.1'; then break; fi
  sleep 1
done

tables=$(sql "select count(*) from pg_tables where schemaname = 'public'")
[ "$tables" = 0 ] || { echo "refusing: the database already has tables. Restore into a new install only." >&2; exit 1; }
roles=$(sql "select count(*) from pg_roles where rolname in ('finance_owner', 'finance_app')")
[ "$roles" = 2 ] || { echo "refusing: the roles are missing; scripts/postgres-init must be there before db first starts." >&2; exit 1; }

# A shell in the server image with the worker's volume and settings. Also creates the files volume.
store() { docker compose run --rm --no-deps -T --entrypoint sh worker -c "$1"; }
driver=$(store 'echo "${FINANCE_STORAGE:-local}"' </dev/null)
if [ "$driver" = local ]; then
  store '[ -z "$(ls -A /data/files)" ]' </dev/null || { echo "refusing: the files volume is not empty." >&2; exit 1; }
fi

# As the superuser: keeps owners, grants and row-level security policies. All or nothing.
db 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --single-transaction --exit-on-error' <"$backup/database.dump"

if [ "$driver" = local ]; then
  store 'tar -C /data/files -xzf -' <"$backup/files.tgz"
  # Every original the database names is there and has its hash.
  sql "select distinct sha256 || '  ' || substr(sha256, 1, 2) || '/' || sha256 from files" |
    store 'cd /data/files && cat >/tmp/sums && { [ ! -s /tmp/sums ] || sha256sum -c /tmp/sums >/tmp/out || { grep -v ": OK$" /tmp/out; exit 1; }; }'
else
  # storage:copy checks each file against its hash and skips what the bucket already has.
  store '
    set -e
    mkdir /tmp/originals
    tar -C /tmp/originals -xzf -
    FINANCE_FILES_DIR=/tmp/originals bun run --cwd /app/packages/server storage:copy --from local --to s3' <"$backup/files.tgz"
  wanted=$(sql "select distinct sha256 from files" | sort)
  held=$(tar -tzf "$backup/files.tgz" | sed -nE 's|.*/([0-9a-f]{64})$|\1|p' | sort)
  missing=$(comm -23 <(echo "$wanted") <(echo "$held"))
  [ -z "$missing" ] || { echo "the backup lacks these originals the database names:" >&2; echo "$missing" >&2; exit 1; }
fi
echo "restored. Check the result, then start the rest: docker compose up -d"
