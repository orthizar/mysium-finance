#!/usr/bin/env bash
# Back up a Compose install: database, originals and configuration (docs/backup.md).
# Run in the directory that holds compose.yaml and .env:   scripts/backup.sh TARGET_DIR
# web, backend and worker are stopped while it runs, so database and originals match; db stays up.
set -euo pipefail
umask 077 # the backup holds every secret and every document
target=${1:?usage: scripts/backup.sh TARGET_DIR}
[ -f compose.yaml ] && [ -f .env ] || { echo "run this in the directory that holds compose.yaml and .env" >&2; exit 1; }
[ ! -e "$target" ] || { echo "$target exists already" >&2; exit 1; }

running=$(docker compose ps --services --status running)
grep -qx db <<<"$running" || { echo "the db service is not running" >&2; exit 1; }
stopped=$(grep -xE 'web|backend|worker' <<<"$running" || true)
# shellcheck disable=SC2086 # one word per service
restart() { [ -z "$stopped" ] || docker compose start $stopped; }
trap restart EXIT
# shellcheck disable=SC2086
[ -z "$stopped" ] || docker compose stop $stopped

mkdir -p "$target"
db() { docker compose exec -T db sh -c "$1"; }
db 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$target/database.dump"

# With FINANCE_STORAGE=s3 the bucket is first copied to a directory inside a throwaway container, so the
# archive has the same layout for both drivers. storage:copy checks every object against its hash.
docker compose run --rm --no-deps -T --entrypoint sh worker -c '
  set -e
  if [ "${FINANCE_STORAGE:-local}" = s3 ]; then
    export FINANCE_FILES_DIR=/tmp/originals
    mkdir "$FINANCE_FILES_DIR"
    bun run --cwd /app/packages/server storage:copy --from s3 --to local >&2
  fi
  tar -C "${FINANCE_FILES_DIR:-/data/files}" -czf - .' </dev/null >"$target/files.tgz"

# Every original the database names must be in the archive.
wanted=$(db 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select distinct sha256 from files"' | sort)
held=$(tar -tzf "$target/files.tgz" | sed -nE 's|.*/([0-9a-f]{64})$|\1|p' | sort)
missing=$(comm -23 <(echo "$wanted") <(echo "$held"))

cp .env compose.yaml "$target/"
[ ! -f compose.override.yaml ] || cp compose.override.yaml "$target/"
mkdir "$target/postgres-init"
cp scripts/postgres-init/*.sh "$target/postgres-init/"
(cd "$target" && find . -type f ! -name SHA256SUMS -exec sha256sum {} + >SHA256SUMS)

if [ -n "$missing" ]; then
  echo "WARNING: backup written, but the store lacks these originals the database names:" >&2
  echo "$missing" >&2
  exit 1
fi
echo "backup written to $target"
