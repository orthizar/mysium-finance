# Dependabot auto-merge

`.github/workflows/dependabot-auto-merge.yml` runs `gh pr merge --auto --squash` on Dependabot
PRs that are patch or minor updates. It does not merge anything itself: GitHub merges the PR
once every check the ruleset requires is green. A PR that fails CI stays open.

## What is automatic

| Dependabot PR | Auto-merge |
|---|---|
| Single bump, same major (`bump x from 4.1.0 to 4.2.3`) | yes |
| Single bump of a 0.x package, patch only (`0.3.1` to `0.3.2`) | yes |
| Single bump of a 0.x package, minor (`0.3.1` to `0.4.0`) | no, may break |
| Major bump | no |
| Group `bun-minor-patch`, `actions-minor-patch`, `docker-images`, `compose-images` | yes |
| Group `actions-security` (security updates, may include majors) | no |
| Digest-only or unparseable version, unknown group, branch not `dependabot/*` | no |

The four groups are the ones `.github/dependabot.yml` limits to `update-types: [minor, patch]`.
If you add a group there, add it to the workflow only if it has the same restriction.

## Why it is safe

The workflow runs on a `schedule` (every 30 minutes) and on `workflow_dispatch`, from the
default branch. There is no `pull_request_target`: this repository does not allow it, and
zizmor rejects it. There is no checkout and no PR code is executed. The job lists open PRs
with `gh pr list --author app/dependabot`, so the author comes from the API and not from an
event actor, which can be spoofed. Titles are passed as data and never placed in script text.
Permissions are `contents: write` and `pull-requests: write` at job level, none at workflow
level. The cost is a delay: auto-merge is enabled up to 30 minutes after a PR opens, and
GitHub then waits for the required checks as usual. Skipped: drafts, PRs that already have
auto-merge, and heads not named `dependabot/*`.

A malicious dependency release is the real risk, not the workflow. The 7-day `cooldown` in
`dependabot.yml`, the required CI and `dependency-review.yml` are the defence. A merged bump
still reaches users only through a release PR that a human merges.

## Setup checklist (repository admin, one time)

- [ ] Settings > General > Pull Requests: enable **Allow auto-merge**. Without it
      `gh pr merge --auto` fails and the job goes red.
- [ ] Settings > Rules > the ruleset for `main`: required status checks are set (CI, `pr-checks`,
      `dependency-review`, workflow-lint). Auto-merge only waits for what is required, so a check
      that is not required is not waited for.
- [ ] The ruleset allows the **squash** merge method.
- [ ] The ruleset does not demand an approving review that Dependabot PRs cannot get, or a
      bypass or approval step exists for them. Otherwise the PR waits forever.
- [ ] Settings > Actions > General: workflow permissions can stay read-only by default; the
      workflow requests its own write scopes.
- [ ] Optional: with "Require branches to be up to date", Dependabot rebases and CI reruns; the
      next scheduled run enables auto-merge again if a push cleared it.

## Known limit

The merge is made with `GITHUB_TOKEN`, and pushes made with it do not start other workflows.
If `release.yml` (release-please) triggers on pushes to `main`, an auto-merged bump does not
start it. The next human merge does. If that matters, enable auto-merge with a GitHub App token
(the release app, see [releasing.md](releasing.md)) instead of `github.token`.
