#!/usr/bin/env bash
# Synthetic cases for gate.jq. Run by workflow-lint and by hand: bash .github/release/gate.test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

ok=$(jq -n '
  "mysium-finance-release[bot]" as $app | {
    repo: "owner/repo", app_login: $app, released_tag: "v0.4.0",
    since_release: {total: 2, messages: ["feat: add a thing (#1)", "fix(web): a bug (#2)\n\nNot a breaking change."]},
    unlisted: {total: 0, messages: []},
    commit_authors: [$app], files: [".release-please-manifest.json", "CHANGELOG.md", "compose.yaml"],
    checks: [{name: "test, typecheck, build", app_id: 15368, status: "completed", conclusion: "success"},
             {name: "pr-checks", app_id: 15368, status: "completed", conclusion: "success"}],
    pr: {state: "open", draft: false, title: "chore: release 0.5.0", mergeable_state: "clean",
         body: "## [0.5.0](https://example.invalid) (2026-01-01)\n\n### Features\n\n* a thing",
         base_ref: "main", head_ref: "release-please--branches--main--components--mysium-finance",
         head_repo: "owner/repo", user_login: $app, user_type: "Bot", labels: ["autorelease: pending"]}
  }')

fail=0
# t NAME true|false JQ-EDIT: the edit is applied to the passing facts.
t() {
  got=$(jq "$3" <<<"$ok" | jq -c -f "$here/gate.jq")
  if [ "$(jq .merge <<<"$got")" = "$2" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: $got"
    fail=1
  fi
}
commit() { printf '.since_release = {total: 1, messages: [%s]}' "$(jq -Rs . <<<"$1")"; }

t "plain release" true .
t "docs commit newer than the PR" true '.unlisted = {total: 1, messages: ["docs: readme"]}'
t "other check failed, state still clean" true '.checks += [{name: "x", app_id: 1, status: "completed", conclusion: "failure"}]'

t "bang commit" false "$(commit 'feat!: drop an API')"
t "scoped bang commit" false "$(commit 'fix(core)!: change a format')"
t "footer" false "$(commit $'feat: x\n\nBREAKING CHANGE: config moved')"
t "hyphenated footer" false "$(commit $'feat: x\n\nBREAKING-CHANGE: config moved')"
t "bang line in a squash body" false "$(commit $'chore: x\n\n* refactor!: remove y')"
t "changelog breaking section" false '.pr.body += "\n\n### ⚠ BREAKING CHANGES\n\n* x"'
t "major bump" false '.pr.title = "chore: release 1.0.0" | .pr.body = "## [1.0.0](u)"'
t "commit list truncated" false '.since_release.total = 300'
t "commit list missing" false 'del(.since_release)'
t "label hold" false '.pr.labels += ["hold"]'
t "label HOLD" false '.pr.labels += ["Hold"]'
t "labels missing" false 'del(.pr.labels)'
t "not pending" false '.pr.labels = []'
t "fork" false '.pr.head_repo = "evil/repo"'
t "deleted fork" false '.pr.head_repo = null'
t "other branch" false '.pr.head_ref = "release-please--evil"'
t "other base" false '.pr.base_ref = "next"'
t "human author" false '.pr.user_login = "someone" | .pr.user_type = "User"'
t "github-actions author" false '.pr.user_login = "github-actions[bot]"'
t "unknown app" false '.app_login = "[bot]" | .pr.user_login = "[bot]" | .commit_authors = ["[bot]"]'
t "foreign commit on the branch" false '.commit_authors += ["someone"]'
t "unattributed commit" false '.commit_authors += [null]'
t "extra file" false '.files += [".github/workflows/release.yml"]'
t "no files" false '.files = []'
t "draft" false '.pr.draft = true'
t "odd title" false '.pr.title = "chore: release 0.5.0 and more"'
t "not newer" false '.released_tag = "v0.5.0"'
t "no published release" false '.released_tag = ""'
t "body truncated" false '.pr.body = "see the notes file"'
t "body missing" false '.pr.body = null'
t "unlisted feature on main" false '.unlisted = {total: 1, messages: ["feat: late"]}'
t "unlisted breaking on main" false '.unlisted = {total: 1, messages: ["ci!: late"]}'
t "check failed" false '.checks[0].conclusion = "failure"'
t "check running" false '.checks[1] |= (.status = "in_progress" | .conclusion = null)'
t "check missing" false 'del(.checks[1])'
t "check from another app" false '.checks[1].app_id = 1'
t "one of two runs failed" false '.checks += [.checks[1] | .conclusion = "failure"]'
t "blocked" false '.pr.mergeable_state = "blocked"'
t "state unknown" false '.pr.mergeable_state = null'
t "empty input" false '{}'

t "Release-As since the release" false "$(commit $'chore: x\n\nRelease-As: 0.9.0')"
t "Release-As as a bullet" false "$(commit $'docs: x\n\n* release-as: 0.9.0')"
t "advisory merge commit" false "$(commit 'Merge commit from fork')"
t "GitHub revert subject" false "$(commit 'Revert "feat: x"')"
t "non-conventional among good ones" false '.since_release = {total: 2, messages: ["feat: a", "update stuff"]}'
t "empty subject" false "$(commit '')"

# s NAME true|false JQ-EDIT: whether the refusal is one that waiting will not cure.
s() {
  got=$(jq "$3" <<<"$ok" | jq -c -f "$here/gate.jq")
  if [ "$(jq .stuck <<<"$got")" = "$2" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: $got"
    fail=1
  fi
}
s "plain release is not stuck" false .
s "unlisted feature only waits" false '.unlisted = {total: 1, messages: ["feat: late"]}'
s "fix bullet in a docs body is stuck" true '.unlisted = {total: 1, messages: ["docs: x\n\n- fix: y"]}'
s "feat line in a ci body is stuck" true '.unlisted = {total: 1, messages: ["ci: x\n\nfeat: y"]}'
t "stuck is never merged" false '.unlisted = {total: 1, messages: ["docs: x\n\n- fix: y"]}'
# f NAME true|false JQ-EDIT: whether waiting for release-please or CI is pointless.
f() {
  got=$(jq "$3" <<<"$ok" | jq -c -f "$here/gate.jq")
  if [ "$(jq .final <<<"$got")" = "$2" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: $got"
    fail=1
  fi
}
f "label hold is final" true '.pr.labels += ["hold"]'
f "breaking commit is final" true "$(commit 'feat!: x')"
f "unattributed commit is final" true '.commit_authors += [null]'
f "Release-As is final" true "$(commit $'chore: x\n\nRelease-As: 0.9.0')"
f "major bump is final" true '.pr.title = "chore: release 1.0.0" | .pr.body = "## [1.0.0](u)"'
f "failed check is final" true '.checks[0].conclusion = "failure"'
f "failed check on an outdated PR waits" false '.checks[0].conclusion = "failure" | .unlisted = {total: 1, messages: ["fix: y"]}'
f "running check waits" false '.checks[0] |= (.status = "in_progress" | .conclusion = null)'
f "missing check waits" false 'del(.checks[1])'
f "unlisted feature waits" false '.unlisted = {total: 1, messages: ["feat: late"]}'
f "stuck commit waits" false '.unlisted = {total: 1, messages: ["docs: x\n\n- fix: y"]}'
f "unknown state waits" false '.pr.mergeable_state = null'
f "blocked waits" false '.pr.mergeable_state = "blocked"'
f "label pending not there yet waits" false '.pr.labels = []'
exit "$fail"
