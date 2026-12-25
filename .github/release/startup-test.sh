#!/usr/bin/env bash
# Starts the release images as a deployment would, before anything is published (docs/releasing.md):
#   1. a fresh install: migrate as finance_owner, backend and worker as finance_app, web /signin;
#   2. an upgrade: the previous release's images set the database up and are given synthetic data
#      through their API, then the new ones take over and must serve the same data.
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
pg=$run-db be=$run-backend wk=$run-worker web=$run-web files=$run-files

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    for c in "$be" "$wk" "$web" "$pg"; do echo "--- $c"; docker logs "$c" 2>&1 | tail -30 || true; done
  fi
  docker rm -fv "$be" "$wk" "$web" "$pg" >/dev/null 2>&1 || true
  docker volume rm -f "$files" >/dev/null 2>&1 || true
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
# The volume of the originals is emptied with it.
new_db() {
  docker rm -fv "$pg" >/dev/null 2>&1 || true
  docker volume rm -f "$files" >/dev/null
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
  local url="postgres://$2@$db:5432/finance" ok='' expected applied
  docker run -d --name "$be" -p 127.0.0.1::8080 \
    -e "DATABASE_URL=$url" -e OIDC_ISSUER=https://auth.example/ \
    -e FINANCE_INTERNAL_TOKEN_FILE=/run/secrets/internal_token -e FINANCE_FILES_DIR=/data/files -e PORT=8080 -v "$files:/data/files" \
    -v "$tmp/internal_token:/run/secrets/internal_token:ro" "$1" backend >/dev/null
  docker run -d --name "$wk" -e "DATABASE_URL=$url" -e FINANCE_FILES_DIR=/data/files -v "$files:/data/files" "$1" worker >/dev/null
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

# --- Synthetic data, put into the previous release through its API and read back from the new one. ---
# Only endpoints that every release since 0.5.0 has. Two members of one household: anna (admin, owns
# the private account) and beat, who must not see it.

# api USER PATH [curl options]: a call of the backend as that person.
api() {
  local user=$1 path=$2
  shift 2
  curl --max-time 20 -sS --fail-with-body -H 'Authorization: Bearer startup-test-token' \
    -H 'X-Finance-Iss: https://auth.example/' -H "X-Finance-Sub: $user" -H "X-Finance-Username: $user" \
    "$@" "http://$addr$path" || die "$path failed as $user" >&2
}
# send USER PATH METHOD JSON
send() { api "$1" "$2" -X "$3" -H 'Content-Type: application/json' -d "$4" >/dev/null; }

jobs_in() { docker exec "$pg" psql -U finance -d finance -Atc "select count(*) from jobs where status in ($1)"; }
# The worker has finished everything that was queued, without a failure.
settle() {
  for _ in $(seq 1 90); do
    [ "$(jobs_in "'failed'")" = 0 ] || die "a worker job failed"
    [ "$(jobs_in "'queued','running'")" = 0 ] && return 0
    sleep 1
  done
  die "the worker did not finish its jobs"
}

# camt FILE IBAN OPENING CLOSING ENTRY...: a camt.053 statement; ENTRY is AMOUNT:CRDT|DBIT:DAY:NAME.
camt() {
  local file=$1 iban=$2 open=$3 close=$4 e amount side day name party
  shift 4
  bal() { echo "<Bal><Tp><CdOrPrtry><Cd>$1</Cd></CdOrPrtry></Tp><Amt Ccy=\"CHF\">$2</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>$3</Dt></Dt></Bal>"; }
  {
    echo '<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr>'
    echo "<Stmt><Id>S1</Id><Acct><Id><IBAN>$iban</IBAN></Id></Acct>$(bal OPBD "$open" 2025-01-01)"
    for e in "$@"; do
      IFS=: read -r amount side day name <<<"$e"
      party=Dbtr
      [ "$side" = DBIT ] && party=Cdtr
      echo "<Ntry><Amt Ccy=\"CHF\">$amount</Amt><CdtDbtInd>$side</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2025-01-$day</Dt></BookgDt><ValDt><Dt>2025-01-$day</Dt></ValDt><NtryDtls><TxDtls><RltdPties><$party><Nm>$name</Nm></$party></RltdPties></TxDtls></NtryDtls></Ntry>"
    done
    echo "$(bal CLBD "$close" 2025-01-31)</Stmt></BkToCstmrStmt></Document>"
  } >"$file"
}

# booking NAME: the id of anna's booking with that counterparty.
booking() {
  local f id=''
  for f in $(api anna /v1/files | jq -r '.files[].id'); do
    id+=$(api anna "/v1/files/$f" | jq -r --arg n "$1" '.transactions[] | select(.text == $n) | .id')
  done
  [ -n "$id" ] || die "no booking '$1'" >&2
  echo "$id"
}

seed() {
  camt "$tmp/shared.xml" CH9300762011623852957 1000.00 2887.25 \
    '2000.00:CRDT:25:Muster AG' '42.75:DBIT:10:Pizzeria Roma' '20.00:CRDT:12:BEISPIEL BEAT' '90.00:DBIT:15:Vorlage Buchhandlung'
  camt "$tmp/private.xml" CH5604835012345678009 500.00 468.50 '31.50:DBIT:08:Beispiel Apotheke'
  api beat /v1/household >/dev/null # beat exists before anna can add him
  send anna /v1/household/members POST '{"username":"beat"}'
  api anna /v1/files -F "file=@$tmp/shared.xml" -F "file=@$tmp/private.xml" >/dev/null
  settle
  local account expense book income
  account=$(api anna /v1/accounts | jq -r '.accounts[] | select(.number | endswith("8009")) | .id')
  [ -n "$account" ] || die "the second statement created no account"
  send anna "/v1/accounts/$account/privacy" PATCH '{"private":true}'
  book=$(booking 'Vorlage Buchhandlung')
  send anna "/v1/transactions/$book/category" POST '{"category":"food.restaurants"}'
  expense=$(booking 'Pizzeria Roma')
  income=$(booking 'BEISPIEL BEAT')
  send anna "/v1/transactions/$expense/reimbursements" POST "{\"incomeId\":\"$income\"}"
  settle
}

# snapshot USER: what that person is served about the seeded data, as stable JSON. Only the fields
# named here are compared, so a release may add more.
snapshot() {
  local user=$1 f t list accounts detail booked details='[]' bookings='[]'
  list=$(api "$user" /v1/files | jq '[.files[] | {id, name, state, private}] | sort_by(.name)')
  accounts=$(api "$user" /v1/accounts | jq '[.accounts[] | {id, number, kind, private, mine, transactionCount}] | sort_by(.number)')
  for f in $(jq -r '.[].id' <<<"$list"); do
    detail=$(api "$user" "/v1/files/$f")
    details=$(jq --argjson d "$detail" '. + [$d | {file: (.file | {id, name, mime, size, private}), parse: .parse.status}]' <<<"$details")
    api "$user" "/v1/files/$f/raw" -o "$tmp/raw"
    cmp -s "$tmp/raw" "$tmp/$(jq -r .file.name <<<"$detail")" || die "the original of a file changed or is gone" >&2
    for t in $(jq -r '.transactions[].id' <<<"$detail"); do
      booked=$(api "$user" "/v1/transactions/$t")
      bookings=$(jq --argjson d "$booked" '. + [$d | (.transaction |
        {id, account_id, file_id, booking_date, amount, text, counterparty, category_id, category_source, private})
        + {linked: [.linked[].id]}]' <<<"$bookings")
    done
  done
  jq -nS --argjson files "$list" --argjson details "$details" --argjson accounts "$accounts" --argjson bookings "$bookings" \
    '{$files, $details, $accounts, bookings: ($bookings | sort_by(.id))}'
}

# check_seeded ANNA BEAT: the snapshots hold what was seeded, so an equal pair cannot be an empty one.
check_seeded() {
  jq -e '([.files[].state] == ["parsed", "parsed"])
    and ([.accounts[] | select(.private and .mine)] | length == 1)
    and (.bookings | length == 5)
    and ([.bookings[] | select(.private)] | length == 1)
    and ([.bookings[] | select(.category_source == "user" and .category_id == "food.restaurants")] | length == 1)
    and ([.bookings[] | select(.linked | length == 1)] | length == 1)' "$1" >/dev/null || die "seeded data is missing"
  jq -e '(.files | length == 1) and (.accounts | length == 1) and (.bookings | length == 4)
    and ([.files[], .accounts[], .bookings[] | select(.private)] == [])' "$2" >/dev/null ||
    die "the other member is not served exactly the shared data"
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
  seed
  for u in anna beat; do snapshot "$u" >"$tmp/$u.before.json"; done
  check_seeded "$tmp/anna.before.json" "$tmp/beat.before.json"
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
if [ "$previous" = yes ]; then
  settle # anything the upgrade queued
  for u in anna beat; do
    snapshot "$u" >"$tmp/$u.after.json"
    diff -u "$tmp/$u.before.json" "$tmp/$u.after.json" || die "the upgrade changed what $u is served"
  done
  check_seeded "$tmp/anna.after.json" "$tmp/beat.after.json"
  echo "seeded data survived the upgrade"
else
  echo "the previous release predates the seeded API: upgraded without data"
fi
echo "upgrade ok"
