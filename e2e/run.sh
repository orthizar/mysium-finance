#!/bin/sh
# The browser smoke test, the same here and in CI. Needs only Docker: a throwaway Postgres and a
# runner container that shares its network namespace. No published ports, no network to create
# (a host can run out of them), nothing written to the checkout.
# Arguments go to `playwright test` (e.g. --repeat-each=3 --project=phone).
# E2E_OUT=<dir> keeps the server logs and, for failed tests, the traces.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
id="finance-e2e-$$"
tmp=$(mktemp -d)
cleanup() {
  docker rm -fv "$id-db" "$id-run" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

random() { od -An -tx1 -N24 /dev/urandom | tr -d ' \n'; }
owner_pw=$(random)
app_pw=$(random)
# Read by the postgres image's own user, hence world-readable; both die with this run.
printf '%s' "$owner_pw" >"$tmp/finance_owner_password"
printf '%s' "$app_pw" >"$tmp/finance_app_password"
chmod 755 "$tmp"
chmod 644 "$tmp/finance_owner_password" "$tmp/finance_app_password"

out=${E2E_OUT:-$tmp/out}
mkdir -p "$out"
out=$(cd "$out" && pwd)

docker build -q -t finance-e2e-runner "$root/e2e" >/dev/null
# The roles come from the same init script as a real install, so row-level security applies.
docker run -d --name "$id-db" \
  -e POSTGRES_DB=finance -e POSTGRES_USER=finance -e POSTGRES_PASSWORD="$(random)" \
  -v "$root/scripts/postgres-init:/docker-entrypoint-initdb.d:ro" \
  -v "$tmp/finance_owner_password:/run/secrets/finance_owner_password:ro" \
  -v "$tmp/finance_app_password:/run/secrets/finance_app_password:ro" \
  postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325 >/dev/null

docker run --rm --name "$id-run" --network "container:$id-db" --init --ipc=host \
  -e CI="${CI:-}" -e OWNER_PASSWORD="$owner_pw" -e APP_PASSWORD="$app_pw" \
  -v "$root:/src:ro" -v "$out:/out" \
  finance-e2e-runner sh /src/e2e/inside.sh "$@"
