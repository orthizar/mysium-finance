#!/usr/bin/env bash
# Merges the open release PR when gate.jq allows it (docs/releasing.md). Run by release-auto-merge.yml.
#   GH_REPO      owner/name
#   GH_TOKEN     read access (contents, pull requests, checks)
#   APP_SLUG     slug of the release GitHub App
#   MERGE_TOKEN  the app's token; a merge made with it starts the release run. Unused with DRY_RUN=1.
#   OUTCOME_FILE optional, for wait-merge.sh: gets merged, nothing, final or wait
# Any failing API call stops the script before the merge.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${GH_REPO:?}" "${APP_SLUG:?}"
branch=release-please--branches--main--components--mysium-finance
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
outcome() { if [ -n "${OUTCOME_FILE:-}" ]; then echo "$1" >"$OUTCOME_FILE"; fi; }
# compare BASE HEAD FILE: the commit messages of BASE..HEAD, with GitHub's own count.
compare() {
  gh api --paginate "repos/$GH_REPO/compare/$1...$2?per_page=100" >"$tmp/compare.json"
  jq -s '{total: .[0].total_commits, messages: [.[].commits[].commit.message], merge_base: .[0].merge_base_commit.sha}' \
    "$tmp/compare.json" >"$3"
}
# latest_release: the tag of the published release, in $released.
latest_release() {
  released=$(gh api "repos/$GH_REPO/releases/latest" --jq .tag_name)
  [[ "$released" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    echo "::error::unexpected release tag"
    exit 1
  }
}

# The head filter only matches branches of this repository, never a fork's.
numbers=$(gh api "repos/$GH_REPO/pulls?state=open&base=main&head=${GH_REPO%%/*}:$branch" --jq '.[].number')
if [ -z "$numbers" ]; then
  echo "no open release PR"
  # A waiting run must know whether release-please still has a PR to open.
  if [ -n "${OUTCOME_FILE:-}" ]; then
    latest_release
    compare "$released" main "$tmp/since.json"
    if jq -n --slurpfile since "$tmp/since.json" '{since_release: $since[0]}' | jq -f "$here/gate.jq" |
      jq -e '.releasable == false' >/dev/null; then
      outcome nothing
    else
      outcome wait
    fi
  fi
  exit 0
fi
[[ "$numbers" =~ ^[0-9]+$ ]] || {
  echo "::error::expected one release PR, got several"
  exit 1
}
n=$numbers

gh api "repos/$GH_REPO/pulls/$n" >"$tmp/pr.json"
head_sha=$(jq -er '.head.sha | select(test("^[0-9a-f]{40}$"))' "$tmp/pr.json")
main_sha=$(gh api "repos/$GH_REPO/git/ref/heads/main" --jq .object.sha)
latest_release

compare "$released" "$main_sha" "$tmp/since.json"
# What main has that the PR branch was not built on: those commits are missing from its changelog.
compare "$main_sha" "$head_sha" "$tmp/pr-range.json"
merge_base=$(jq -er '.merge_base | select(test("^[0-9a-f]{40}$"))' "$tmp/pr-range.json")
compare "$merge_base" "$main_sha" "$tmp/unlisted.json"

gh api --paginate "repos/$GH_REPO/pulls/$n/commits?per_page=100" | jq -s '[.[][] | .author.login]' >"$tmp/authors.json"
gh api --paginate "repos/$GH_REPO/pulls/$n/files?per_page=100" |
  jq -s '[.[][] | .filename, (.previous_filename // empty)]' >"$tmp/files.json"
gh api --paginate "repos/$GH_REPO/commits/$head_sha/check-runs?per_page=100" |
  jq -s '[.[].check_runs[] | {name, app_id: .app.id, status, conclusion}]' >"$tmp/checks.json"

jq -n --arg repo "$GH_REPO" --arg app "${APP_SLUG}[bot]" --arg released "$released" \
  --slurpfile pr "$tmp/pr.json" --slurpfile since "$tmp/since.json" --slurpfile unlisted "$tmp/unlisted.json" \
  --slurpfile authors "$tmp/authors.json" --slurpfile files "$tmp/files.json" --slurpfile checks "$tmp/checks.json" '
  $pr[0] as $p | {
    repo: $repo, app_login: $app, released_tag: $released,
    since_release: $since[0], unlisted: $unlisted[0],
    commit_authors: $authors[0], files: $files[0], checks: $checks[0],
    pr: {state: $p.state, draft: $p.draft, title: $p.title, body: $p.body, mergeable_state: $p.mergeable_state,
         base_ref: $p.base.ref, head_ref: $p.head.ref, head_repo: $p.head.repo.full_name,
         user_login: $p.user.login, user_type: $p.user.type, labels: [$p.labels[].name]}
  }' >"$tmp/facts.json"

jq -f "$here/gate.jq" "$tmp/facts.json" >"$tmp/decision.json"
if ! jq -e '.merge == true' "$tmp/decision.json" >/dev/null; then
  echo "PR #$n: not merging"
  jq -r '.reasons[] | "  - " + .' "$tmp/decision.json"
  outcome "$(jq -r 'if .final then "final" else "wait" end' "$tmp/decision.json")"
  if jq -e '.stuck == true' "$tmp/decision.json" >/dev/null; then
    echo "::error::PR #$n is stuck: a commit on main has a releasable-looking line in its body only (such as '- fix: ...'). If release-please does not add it to the PR, merge the PR by hand."
    exit 1
  fi
  exit 0
fi

# Narrow the window: main must not have moved and nobody may have added `hold` meanwhile.
[ "$(gh api "repos/$GH_REPO/git/ref/heads/main" --jq .object.sha)" = "$main_sha" ] || {
  echo "PR #$n: main moved; the next run decides"
  outcome wait
  exit 0
}
held=$(gh api "repos/$GH_REPO/issues/$n/labels?per_page=100" --jq 'any(.[]; .name | ascii_downcase == "hold")')
[ "$held" = false ] || {
  echo "PR #$n: not merging, label hold"
  outcome final
  exit 0
}

if [ "${DRY_RUN:-}" = 1 ]; then
  echo "PR #$n: would merge $head_sha"
  outcome merged
  exit 0
fi
# `sha` makes GitHub refuse if the branch changed since it was judged. The ruleset still applies.
if ! GH_TOKEN=${MERGE_TOKEN:?} gh api -X PUT "repos/$GH_REPO/pulls/$n/merge" \
  -f merge_method=squash -f sha="$head_sha" --jq .message; then
  # The other run (push and schedule can overlap) may have been first.
  [ "$(gh api "repos/$GH_REPO/pulls/$n" --jq .merged)" = true ] || exit 1
fi
outcome merged
echo "PR #$n: merged"
