#!/usr/bin/env bash
# Runs auto-merge.sh until it merges, has nothing to do, meets a refusal that waiting cannot lift, or
# the time is up (docs/releasing.md). Run by release-auto-merge.yml, with auto-merge.sh's variables and
#   WAIT_SECONDS   how long to keep trying; 0 (the default) tries once
#   WAIT_INTERVAL  seconds between tries (default 60)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
wait=${WAIT_SECONDS:-0}
interval=${WAIT_INTERVAL:-60}
file=$(mktemp)
trap 'rm -f "$file"' EXIT
deadline=$((SECONDS + wait))
while :; do
  : >"$file"
  status=0
  # Its own process: `set -e` stays in force there, so a failed API call never reaches the merge.
  OUTCOME_FILE=$file bash "$here/auto-merge.sh" || status=$?
  case $(cat "$file") in
    merged | nothing | final) exit "$status" ;;
  esac
  # `wait`, a stuck PR or a failed call: release-please, CI or the API may not be done yet.
  if ((wait == 0 || SECONDS + interval > deadline)); then
    break
  fi
  sleep "$interval"
done
if ((wait > 0)); then
  echo "::warning::gave up after ${wait}s; the scheduled run tries again"
fi
exit "$status"
