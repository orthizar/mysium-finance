#!/usr/bin/env bash
# Starts the release images as a deployment would, before anything is published (docs/releasing.md):
#   1. a fresh install: migrate as finance_owner, backend and worker as finance_app, web /signin;
#   2. an upgrade: the previous release's images set the database up, then the new ones take over.
# Throwaway containers on Docker's default bridge, removed on exit; safe to run on a workstation.
#   SERVER_IMAGE, WEB_IMAGE  the images under test
#   INIT_SCRIPT              scripts/postgres-init/10-finance-roles.sh of the new release
#   PREVIOUS_SERVER_IMAGE    previous published server image; empty skips the upgrade
#   PREVIOUS_INIT_SCRIPT     its init script; only needed when it has the `migrate` command
set -euo pipefail
: "${SERVER_IMAGE:?}" "${WEB_IMAGE:?}" "${INIT_SCRIPT:?}"

# postgres:17-alpine, pinned by digest. Bump it by hand with the base images.
PG_IMAGE=postgres@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325
run=startup-test-$$
tmp=$(mktemp -d)
pg=$run-db be=$run-backend wk=$run-worker web=$run-web

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    for c in "$be" "$wk" "$web" "$pg"; do echo "--- $c"; docker logs "$c" 2>&1 | tail -30 || true; done
  fi
  docker rm -fv "$be" "$wk" "$web" "$pg" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
die() { echo "::error::$1"; exit 1; }

# Readable by the images' users (the server runs as uid 99, postgres reads its files as uid 70).
chmod 755 "$tmp"
printf 'startup-test-token\n' > "$tmp/internal_token"
printf 'startup-owner' > "$tmp/finance_owner_password"
printf 'startup-app' > "$tmp/finance_app_password"
chmod 644 "$tmp"/*

# new_db [INIT_SCRIPT]: an empty database with compose.yaml's superuser; with a script, also its roles.
new_db() {
  docker rm -fv "$pg" >/dev/null 2>&1 || true
  local init=()
  if [ -n "${1:-}" ]; then
    cp "$1" "$tmp/init.sh"
    chmod 644 "$tmp/init.sh"
    init=(-v "$tmp/init.sh:/docker-entrypoint-initdb.d/10-finance-roles.sh:ro")
  fi
  docker run -d --name "$pg" \
    -e POSTGRES_USER=finance -e POSTGRES_DB=finance -e POSTGRES_PASSWORD=startup-super \
    -v "$tmp/finance_owner_password:/run/secrets/finance_owner_password:ro" \
    -v "$tmp/finance_app_password:/run/secrets/finance_app_password:ro" \
    "${init[@]}" "$PG_IMAGE" >/dev/null
  # Over TCP: the temporary server that runs the init scripts listens on the socket only.
  for _ in $(seq 1 60); do
    if docker exec "$pg" pg_isready -q -h 127.0.0.1 -U finance -d finance; then
      db=$(docker inspect -f '{{.NetworkSettings.Networks.bridge.IPAddress}}' "$pg")
      return 0
    fi
    sleep 1
  done
  die "postgres did not start"
}

# migrate_as IMAGE USER:PASSWORD: the one-shot migrate step, the only one with that login.
migrate_as() {
  timeout 300 docker run --rm -e "DATABASE_MIGRATE_URL=postgres://$2@$db:5432/finance" "$1" migrate \
    || die "migrate failed as ${2%%:*}"
}

has_migrate() {
  docker run --rm --entrypoint sh "$1" -c \
    'if [ -f /app/packages/server/src/migrate-cli.ts ]; then echo yes; else echo no; fi'
}

stop_app() { docker rm -f "$be" "$wk" >/dev/null 2>&1 || true; }

code() { curl --max-time 10 -s -o /dev/null -w '%{http_code}' "$@" || true; }

# start_app IMAGE USER:PASSWORD: backend and worker, with no DATABASE_MIGRATE_* at all; then check them.
start_app() {
  stop_app
  local url="postgres://$2@$db:5432/finance" addr ok='' expected applied
  docker run -d --name "$be" -p 127.0.0.1::8080 \
    -e "DATABASE_URL=$url" -e OIDC_ISSUER=https://auth.example/ \
    -e FINANCE_INTERNAL_TOKEN_FILE=/run/secrets/internal_token -e FINANCE_FILES_DIR=/tmp/files -e PORT=8080 \
    -v "$tmp/internal_token:/run/secrets/internal_token:ro" "$1" backend >/dev/null
  docker run -d --name "$wk" -e "DATABASE_URL=$url" -e FINANCE_FILES_DIR=/tmp/files "$1" worker >/dev/null
  addr=$(docker port "$be" 8080/tcp | head -1)
  for _ in $(seq 1 60); do
    if [[ "$(curl --max-time 10 -fsS "http://$addr/health" 2>/dev/null || true)" == *'"ok":true'* ]] &&
      docker logs "$wk" 2>&1 | grep '^\[worker\] started' >/dev/null; then
      ok=1
      break
    fi
    sleep 1
  done
  [ -n "$ok" ] || die "backend /health or the worker did not come up"
  # Every migration file shipped in the image is recorded.
  expected=$(docker run --rm --entrypoint sh "$1" -c 'ls /app/packages/core/src/db/migrations/*.sql | wc -l')
  applied=$(docker exec "$pg" psql -U finance -d finance -Atc 'select count(*) from schema_migrations')
  echo "migrations: $applied applied, $expected shipped"
  { [ "$expected" -gt 0 ] && [ "$applied" = "$expected" ]; } || die "migrations not fully applied"
  # The API refuses unauthenticated calls and answers authenticated ones.
  [ "$(code "http://$addr/v1/status")" = 401 ] || die "/v1/status answered without a token"
  curl --max-time 10 -fsS -H 'Authorization: Bearer startup-test-token' -H 'X-Finance-User: verify' \
    "http://$addr/v1/status" >/dev/null || die "/v1/status failed with the token"
  sleep 3 # a worker that dies on its first poll must not pass
  [ "$(docker inspect -f '{{.State.Running}}' "$wk")" = true ] || die "worker exited"
}

owner=finance_owner:startup-owner app=finance_app:startup-app super=finance:startup-super

echo "== fresh install"
new_db "$INIT_SCRIPT"
migrate_as "$SERVER_IMAGE" "$owner"
start_app "$SERVER_IMAGE" "$app"
stop_app

docker run -d --name "$web" -p 127.0.0.1::8080 -e AUTH_SECRET=startup-test -e OIDC_ISSUER=https://auth.example/ "$WEB_IMAGE" >/dev/null
addr=$(docker port "$web" 8080/tcp | head -1)
ok=
for _ in $(seq 1 60); do
  if [ "$(code "http://$addr/signin")" = 200 ]; then
    ok=1
    break
  fi
  sleep 1
done
[ -n "$ok" ] || die "/signin never answered 200"
echo "fresh install ok"

if [ -z "${PREVIOUS_SERVER_IMAGE:-}" ]; then
  echo "no previous release: upgrade test skipped"
  exit 0
fi

echo "== upgrade from $PREVIOUS_SERVER_IMAGE"
previous=$(has_migrate "$PREVIOUS_SERVER_IMAGE")
if [ "$previous" = yes ]; then
  new_db "${PREVIOUS_INIT_SCRIPT:?}"
  migrate_as "$PREVIOUS_SERVER_IMAGE" "$owner"
  start_app "$PREVIOUS_SERVER_IMAGE" "$app"
  stop_app
else
  # Up to 0.4.0 the backend migrated by itself, as the superuser. Then docs/upgrading.md:
  # create the roles and migrate once as that superuser.
  new_db
  start_app "$PREVIOUS_SERVER_IMAGE" "$super"
  stop_app
  docker exec -i "$pg" sh -s <"$INIT_SCRIPT"
  migrate_as "$SERVER_IMAGE" "$super"
fi
# What `docker compose up -d` does on every later start.
migrate_as "$SERVER_IMAGE" "$owner"
start_app "$SERVER_IMAGE" "$app"
echo "upgrade ok"
