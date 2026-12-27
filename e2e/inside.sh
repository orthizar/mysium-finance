#!/bin/sh
# Runs in the runner container (run.sh): builds the web app as Dockerfile.web does, starts the OIDC
# provider, backend, worker and web, then the tests. Works on a copy, so the checkout stays clean.
set -eu
mkdir /work
tar -C /src --exclude=node_modules --exclude=.next --exclude=.git --exclude=.claude --exclude=.env -cf - . | tar -C /work -xf -
cd /work
bun install --frozen-lockfile
(cd e2e && bun install --frozen-lockfile && bun run typecheck && bun fixture.ts /tmp/fixture)
(cd packages/web && bun --bun ./node_modules/.bin/next build)
standalone=packages/web/.next/standalone
cp -r packages/web/.next/static "$standalone/packages/web/.next/static"
cp -r packages/web/public "$standalone/packages/web/public"

# Retried until the database accepts TCP (while it initialises it listens on a socket only).
n=0
until DATABASE_MIGRATE_URL="postgres://finance_owner:$OWNER_PASSWORD@127.0.0.1:5432/finance" bun packages/server/src/migrate-cli.ts >/out/migrate.log 2>&1; do
  n=$((n + 1))
  [ "$n" -lt 30 ] || { tail -n 40 /out/migrate.log; exit 1; }
  sleep 1
done

token=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
printf '%s' "$token" >/tmp/internal_token
export NODE_ENV=production
export FX_SYNC=off # a test asks nobody outside this container
export DATABASE_URL="postgres://finance_app:$APP_PASSWORD@127.0.0.1:5432/finance"
export FINANCE_INTERNAL_TOKEN_FILE=/tmp/internal_token FINANCE_FILES_DIR=/tmp/files
export OIDC_ISSUER=http://localhost:9000

bun e2e/oidc.ts >/out/oidc.log 2>&1 &
PORT=8081 bun packages/server/src/backend.ts >/out/backend.log 2>&1 &
bun packages/server/src/worker.ts >/out/worker.log 2>&1 &
worker=$!
AUTH_URL=http://localhost:3000 AUTH_SECRET="$token" OIDC_CLIENT_ID=finance-e2e OIDC_CLIENT_SECRET=e2e-not-a-secret \
  OIDC_NAME="Test SSO" FINANCE_ALLOWED_USERS=anna FINANCE_BACKEND_URL=http://localhost:8081 \
  FINANCE_INTERNAL_TOKEN="$token" PORT=3000 HOSTNAME=0.0.0.0 \
  bun "$standalone/packages/web/server.js" >/out/web.log 2>&1 &

logs() { tail -n 60 /out/*.log; }
for url in http://localhost:9000/.well-known/openid-configuration http://localhost:8081/health http://localhost:3000/signin; do
  curl -fsS -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors "$url" 2>/dev/null || { echo "not up: $url"; logs; exit 1; }
done

status=0
(cd e2e && ./node_modules/.bin/playwright test --output /out/test-results "$@") || status=$?
kill -0 "$worker" 2>/dev/null || { echo "the worker died"; status=1; }
[ "$status" = 0 ] || logs
exit "$status"
