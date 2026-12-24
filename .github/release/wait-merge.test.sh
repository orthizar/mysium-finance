#!/usr/bin/env bash
# wait-merge.sh and auto-merge.sh against a stubbed `gh`. Run by workflow-lint and by hand.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"

# The stub answers from files in $STUB; `fail` in one fails the call. `name.N` replaces `name` from the
# Nth try on.
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
url='' filter=. method=GET
shift # api
while [ $# -gt 0 ]; do
  case $1 in
    --jq) filter=$2 && shift ;;
    -X) method=$2 && shift ;;
    -f) shift ;;
    --paginate) ;;
    *) url=$1 ;;
  esac
  shift
done
case $url in
  *'/pulls?'*) name=list && echo x >>"$STUB/tries" ;;
  */merge) name=put ;;
  */pulls/7) name=pr ;;
  */git/ref/*) name=ref ;;
  */releases/latest) name=release ;;
  */compare/v*) name=since ;;
  */compare/bbbb*) name=range ;;
  */compare/cccc*) name=unlisted ;;
  */pulls/7/commits*) name=authors ;;
  */pulls/7/files*) name=files ;;
  */check-runs*) name=checks ;;
  */labels*) name=labels ;;
  *) exit 9 ;;
esac
try=$(wc -l <"$STUB/tries")
file=$STUB/$name
for i in $(seq 1 "$try"); do
  if [ -e "$STUB/$name.$i" ]; then file=$STUB/$name.$i; fi
done
if [ "$method" != GET ]; then echo merge >>"$STUB/merges"; fi
if [ "$(cat "$file")" = fail ]; then exit 1; fi
jq -r "$filter" "$file"
STUB
chmod +x "$work/bin/gh"

a=$(printf 'a%.0s' {1..40}) b=$(printf 'b%.0s' {1..40}) c=$(printf 'c%.0s' {1..40})
app='release[bot]'
range() {
  jq -n --arg base "$c" '{total_commits: ($ARGS.positional | length), merge_base_commit: {sha: $base},
    commits: [$ARGS.positional[] | {commit: {message: .}}]}' --args "$@"
}
checks() {
  jq -n --arg s "$1" --arg c "$2" '{check_runs: [("test, typecheck, build", "pr-checks")
    | {name: ., app: {id: 15368}, status: $s, conclusion: $c}]}'
}

# A release PR that may be merged.
scenario() {
  STUB=$work/s && rm -rf "$STUB" && mkdir "$STUB"
  : >"$STUB/tries" && : >"$STUB/merges"
  echo '[{"number":7}]' >"$STUB/list"
  jq -n --arg app "$app" --arg sha "$a" '{state: "open", draft: false, title: "chore: release 0.5.0",
    body: "## [0.5.0](u)", mergeable_state: "clean", merged: false, base: {ref: "main"},
    head: {sha: $sha, ref: "release-please--branches--main--components--mysium-finance", repo: {full_name: "o/r"}},
    user: {login: $app, type: "Bot"}, labels: [{name: "autorelease: pending"}]}' >"$STUB/pr"
  jq -n --arg sha "$b" '{object: {sha: $sha}}' >"$STUB/ref"
  echo '{"tag_name":"v0.4.0"}' >"$STUB/release"
  range "feat: a" >"$STUB/since"
  range >"$STUB/range"
  range >"$STUB/unlisted"
  jq -n --arg app "$app" '[{author: {login: $app}}]' >"$STUB/authors"
  echo '[{"filename":"CHANGELOG.md"}]' >"$STUB/files"
  checks completed success >"$STUB/checks"
  echo '[]' >"$STUB/labels"
  echo '{"message":"ok"}' >"$STUB/put"
}

fail=0
# t NAME STATUS TRIES MERGES [WAIT_SECONDS]: TRIES `+` means more than one.
t() {
  local status=0 tries merges
  STUB=$STUB PATH="$work/bin:$PATH" GH_REPO=o/r APP_SLUG=release GH_TOKEN=x MERGE_TOKEN=x \
    WAIT_INTERVAL=0 WAIT_SECONDS="${5-3}" bash "$here/wait-merge.sh" >"$STUB/log" 2>&1 || status=$?
  tries=$(wc -l <"$STUB/tries") merges=$(wc -l <"$STUB/merges")
  if [ "$3" = + ] && [ "$tries" -gt 1 ]; then tries=+; fi
  if [ "$status $tries $merges" = "$2 $3 $4" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: status/tries/merges $status $tries $merges"
    tail -n 8 "$STUB/log"
    fail=1
  fi
}

scenario && t "merges at once" 0 1 1
scenario && checks in_progress "" >"$STUB/checks" && checks completed success >"$STUB/checks.3" &&
  t "waits for the checks" 0 3 1
scenario && echo '[]' >"$STUB/list" && echo '[{"number":7}]' >"$STUB/list.2" && t "waits for the PR" 0 2 1
scenario && range "feat: late" >"$STUB/unlisted" && range >"$STUB/unlisted.3" &&
  t "waits for the PR to list main" 0 3 1
scenario && range "docs: x"$'\n\n'"- fix: y" >"$STUB/unlisted" && range >"$STUB/unlisted.2" &&
  t "a body-only line is given time" 0 2 1
scenario && range "docs: x"$'\n\n'"- fix: y" >"$STUB/unlisted" && t "stuck to the end fails" 1 + 0
scenario && echo '[]' >"$STUB/list" && range "docs: x" >"$STUB/since" && t "nothing to release" 0 1 0
scenario && range "feat!: a" >"$STUB/since" && t "breaking stops" 0 1 0
scenario && echo '[{"name":"hold"}]' >"$STUB/labels" && t "late hold stops" 0 1 0
scenario && echo '[{"author":null}]' >"$STUB/authors" && t "unattributed commit stops" 0 1 0
scenario && checks completed failure >"$STUB/checks" && t "failed check stops" 0 1 0
scenario && checks in_progress "" >"$STUB/checks" && t "gives up, run stays green" 0 + 0
scenario && checks in_progress "" >"$STUB/checks" && t "backup run tries once" 0 1 0 0
scenario && echo fail >"$STUB/release" && echo '{"tag_name":"v0.4.0"}' >"$STUB/release.2" &&
  t "retries a failed call" 0 2 1
scenario && echo fail >"$STUB/release" && t "a lasting failure fails" 1 + 0
scenario && echo fail >"$STUB/put" && t "refused merge fails" 1 1 1 0
scenario && echo fail >"$STUB/put" && jq '.merged = true' "$STUB/pr" >"$STUB/x" &&
  cp "$STUB/x" "$STUB/pr" && t "merged by the other run" 0 1 1 0
exit "$fail"
