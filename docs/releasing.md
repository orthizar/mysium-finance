# Releasing

Releases are automated, immutable and verifiable. Nobody tags by hand.

## How a release happens

1. **Commits** land on `main` as [Conventional Commits](https://www.conventionalcommits.org/).
   `feat` bumps the minor version, `fix`/`perf`/`deps`/`security` the patch. A `!` or a
   `BREAKING CHANGE:` footer bumps the major, except before 1.0.0, where it bumps the minor.
   **Every merge releases:** a merge with such a commit gets its release without further action.
   `docs`, `ci`, `chore`, `test`, `refactor`, `build` and `style` commits change nothing a user
   runs as far as the changelog goes, open no release PR and ship with the next release.
2. **The release PR.** On every push to `main`, the `release-please` job of
   [`.github/workflows/release.yml`](../.github/workflows/release.yml) opens or updates a PR
   titled `chore: release X.Y.Z`. It bumps `version` in `packages/core`, `packages/server` and
   `packages/web` (one version for the whole repo), `.release-please-manifest.json`, and
   `CHANGELOG.md`. Edit commit messages, not the changelog.
3. **The release PR merges by itself** once its required checks pass
   ([Automatic merge](#automatic-merge)). Merging it makes release-please create the tag `vX.Y.Z` on the merge commit
   and a **draft** GitHub Release with the changelog as notes (`draft` and
   `force-tag-creation` in [`release-please-config.json`](../release-please-config.json)).
4. **`image` job** (server and web, in parallel), checked out at the release commit:
   - refuses to build unless all three `package.json` versions equal the tag;
   - builds and pushes `ghcr.io/orthizar/mysium-finance-{server,web}` by digest only, with
     BuildKit provenance (`mode=max`) and OCI labels. No version tag exists yet;
   - smoke-tests the pushed digest (web serves `/signin`, server imports the parse job);
   - generates an SPDX JSON SBOM with Syft (`anchore/sbom-action`);
   - signs the digest with cosign, keyless (Sigstore, GitHub OIDC);
   - pushes a SLSA build-provenance attestation and an SBOM attestation (`actions/attest`)
     to the registry and to the repository's attestations;
   - records `IMAGE:VERSION@DIGEST` for the publish job.
5. **`startup` job** starts the two digests before anything is published
   ([`startup-test.sh`](../.github/release/startup-test.sh), which also runs on a workstation with
   locally built images):
   - **fresh install:** on an empty Postgres (pinned by digest) with the roles of
     `scripts/postgres-init`, the one-shot `migrate` command runs as `finance_owner` (the only step
     with that login), then the backend and the worker run as `finance_app` with no migration
     variables. The worker must be running, `/health` must answer, every migration in the image must
     be recorded in `schema_migrations`, and `/v1/status` must refuse a call without the token and
     answer one with it. The web image must answer `/signin` with 200;
   - **upgrade:** the server image of the highest published release below this one sets up a database
     (its own init script and `migrate`) and is given synthetic data through its API: two camt.053
     statements (so originals on the volume, accounts and bookings), a second household member, an
     account made private, a category set by hand and a payback link. Then the new image migrates it,
     passes the same checks, and must serve both members what the old one served, originals byte for
     byte, with nothing private for the other member. Only this data is covered, so a migration that
     fails on other data (card bills, investments, receipts) is not caught. A release that renames or
     drops one of the compared API fields fails here, and the script changes with it. For 0.4.0 and
     older, which migrated at start as the superuser, the test follows [upgrading.md](upgrading.md),
     without data.
6. **`publish` job** adds the `X.Y.Z` tag to each verified digest (it fails if the tag already
   points at another digest, so a re-run cannot move a version), writes `IMAGE:VERSION@DIGEST`
   to the run summary (a downstream deploy reads this line). It uploads to the draft
   release: one SBOM per image, `images.txt` (the image references with digests) and
   `checksums.txt` (SHA-256 of the other assets). It attests the assets, then publishes the release and marks it latest, unless a newer release is
   already published (a late re-run of an older one). From that moment the
   release, its assets and its tag can no longer change.

Everything after the merge runs in one workflow run. Only the release-please step uses a GitHub App
token, with a `GITHUB_TOKEN` fallback (so the release PR runs CI, see below); every other job there
uses `GITHUB_TOKEN`. The build is
deliberately not a separate `on: push: tags` workflow, so it never depends on which token
created the tag.

### If a release run fails

The tag and the draft exist, nothing is published, and the run opens an issue
"Release X.Y.Z was not published". Fix the cause and use **Re-run failed
jobs** on the same run (within 30 days); the `release-please` outputs are reused. If the cause
is in the code, delete the draft release and the tag (allowed for an admin under the ruleset
below, because the release was never published), revert the release commit's effect with a
`fix:` commit and let the next release PR take over. A version number that reached the registry
is never reused for different content.

### Forcing a version

Add a commit to `main` whose body contains `Release-As: X.Y.Z`. The next release PR uses it.

## Verifying a release

Replace `X.Y.Z`. Use the digest from `images.txt` to verify exactly what you run.

```bash
IMG=ghcr.io/orthizar/mysium-finance-server:X.Y.Z

# Build provenance: built by this repo's release workflow from main.
gh attestation verify "oci://$IMG" --repo orthizar/mysium-finance \
  --signer-workflow orthizar/mysium-finance/.github/workflows/release.yml

# SBOM attestation (Syft writes SPDX 2.3).
gh attestation verify "oci://$IMG" --repo orthizar/mysium-finance \
  --predicate-type https://spdx.dev/Document/v2.3

# cosign signature, keyless. The release workflow runs on pushes to main.
cosign verify "$IMG" \
  --certificate-identity-regexp '^https://github\.com/orthizar/mysium-finance/\.github/workflows/release\.yml@refs/heads/main$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# Release assets.
gh release download vX.Y.Z --repo orthizar/mysium-finance --dir rel
(cd rel && sha256sum -c checksums.txt)
# checksums.txt lists the attested files; it is not itself a subject.
gh attestation verify rel/images.txt --repo orthizar/mysium-finance   # or any listed asset
gh release verify vX.Y.Z --repo orthizar/mysium-finance                  # immutable-release attestation
gh release verify-asset vX.Y.Z rel/images.txt --repo orthizar/mysium-finance
```

Pin deployments by digest (`image: ghcr.io/...:X.Y.Z@sha256:...`), not by tag alone.

## Automatic merge

[`release-auto-merge.yml`](../.github/workflows/release-auto-merge.yml) merges the release PR with
the release app's token, which starts the release run. It runs:

- **on every push to `main`:** it waits up to 25 minutes
  ([`wait-merge.sh`](../.github/release/wait-merge.sh), one try a minute) for release-please to list
  `main` in the PR and for the checks to pass. It stops early when there is nothing to release, or on
  a refusal that waiting cannot lift: `hold`, anything breaking, `Release-As:`, a commit without a
  Conventional Commit subject, a PR that is not purely the app's, or a failed required check on a PR
  that lists all of `main`. A newer push replaces the waiting run. Failed API calls are retried;
- **on a schedule and on demand**, as a backup, with a single try. The cron says every 15 minutes,
  but GitHub runs it only every few hours.

So after removing `hold` or re-running a failed check, start the workflow by hand or wait for the
schedule.

[`gate.jq`](../.github/release/gate.jq) decides; anything it cannot determine means **do not merge**,
and the run's log lists the reasons. It merges only if all of this holds:

- the PR is the app's own: opened by `<slug>[bot]` from
  `release-please--branches--main--components--mysium-finance` in this repository, only the app's
  commits, only the files a release changes;
- it is labelled `autorelease: pending` and not **`hold`**;
- `test, typecheck, build` and `pr-checks` passed, and GitHub reports the PR as clean (so a failing
  optional check blocks it too);
- **nothing is breaking:** no commit since the last *published* release has a `!` or a
  `BREAKING CHANGE:` footer, the changelog has no breaking section, and the major version is the same;
- every commit since the last published release has a Conventional Commit subject and none has a
  `Release-As:` line. A security advisory merged from its private fork lands as `Merge commit from
  fork`, which says nothing about what it changes, so **the release that contains it is merged by
  hand**;
- the changelog is complete: `main` holds no releasable commit newer than the PR. If only the
  body of such a commit looks releasable (a `- fix:` bullet under a `docs` or `ci` subject),
  release-please may never add it; the run then **fails** so that someone merges by hand.

To stop a release, add `hold` to the release PR (remove it to let it go), or disable the workflow.
To release something breaking, merge the release PR by hand after reading it. The gate only sees
what commit messages say: **mark every change that needs an upgrade step with `!`**.

The rules have synthetic tests: `bash .github/release/gate.test.sh` (needs `jq`). To see the decision
for the open release PR without merging:

```bash
GH_REPO=orthizar/mysium-finance APP_SLUG=<app slug> GH_TOKEN=$(gh auth token) DRY_RUN=1 \
  bash .github/release/auto-merge.sh
```

## Post-release verification

After `publish`, the `verify` job of the release workflow checks what a user would pull,
not what the build jobs reported. It has `contents: read` and `attestations: read` only, so it
cannot change the (immutable) release or the images. It:

1. downloads the published release's assets, checks `checksums.txt`, and runs
   `gh release verify`, `gh release verify-asset` and `gh attestation verify` on `images.txt`;
2. reads the `IMAGE:VERSION@DIGEST` lines from `images.txt` (one server, one web, for this
   repository and this version) and, for each digest, runs the commands from
   [Verifying a release](#verifying-a-release): provenance and SBOM attestations, and the cosign
   keyless signature with the identity of this repository's release workflow on `main` or the
   tag. It also checks that the `X.Y.Z` tag still resolves to that digest.

Starting the images is not repeated here: `startup` ran those same digests before they were
published.

If a job fails, times out or is cancelled (`release-please` included), the separate `report-failure` job (the only one with
`issues: write`) opens an issue, or comments on the open one: "release-please did not finish",
"Release X.Y.Z was not published" or, after publishing, "Release X.Y.Z failed verification". A published release cannot be edited
or deleted: fix forward with a new release, and if the image itself is bad, say so in the issue
and do not deploy that digest. To re-check without a new release, re-run the failed jobs of the
release workflow run (within 30 days).

## Decisions

- **No `:latest` tag.** A mutable tag defeats immutable releases: what `:latest` means
  changes under the user, and a deploy cannot be reproduced from it. Deploy a version, and
  update it with the release PRs of your own deployment (Dependabot or Renovate can bump
  the pinned image). Images published before 0.3.0 may still carry an old `:latest`; it is
  no longer updated.
- **Every merge releases.** `main` is reviewed and protected, so a second manual step only
  delays fixes and piles changes into large upgrades. Breaking releases and `hold` stay with a
  human.
- **The release is tested before it is published.** A published release is immutable and nobody
  watches an automatic one, so a start-up or upgrade failure must stop it at the draft.
- **A gate of our own instead of GitHub's "auto-merge".** Auto-merge stays enabled when a later
  push adds a breaking change or someone adds `hold`; the gate judges the PR at the moment it
  merges it. Also rejected: `workflow_run` and `pull_request_target` triggers (privileged runs
  driven by PR events) and a ruleset bypass. A run on `push` waits for the PR because the schedule
  alone left releases hours late.
- **release-please** over semantic-release or changesets: it keeps a reviewable release PR
  (the place to read the changelog, and to stop a release), needs no Node toolchain in the repo, supports draft
  releases with eager tags (required for immutable releases), and runs with the App token (`GITHUB_TOKEN` fallback).
- **`release-type: simple` with `extra-files`** instead of `node`: the root `package.json`
  has no version and is private; the three workspace `package.json` files carry the version.
  `bun.lock` is not updated: Bun does not check workspace versions against the lockfile.
- **One SBOM generator.** BuildKit's `sbom=true` is off; the Syft SPDX document is the one
  that is attested, pushed and attached, so there are not two SBOMs that can disagree.
- **No build cache in releases.** The GitHub Actions cache is shared across runs on `main`;
  a release must not build from entries another workflow could have written.
- **`actions/attest`** instead of `actions/attest-build-provenance` and `actions/attest-sbom`:
  since v4 both are thin wrappers over `actions/attest`, and `attest-sbom` is deprecated.
  Storage records are off because they exist only for organisation-owned repositories.
- **A GitHub App token for release-please.** A release PR opened by `GITHUB_TOKEN` would not
  trigger CI, and `main` requires CI. The `release-please` job mints a short-lived token from a
  GitHub App installed only on this repository (Contents, Pull requests and Issues read/write),
  configured as variable `RELEASE_APP_CLIENT_ID`, variable `RELEASE_APP_SLUG` (the app's URL
  slug; `pr-checks` uses it to exempt the app's `<slug>[bot]` release PRs from the linked-issue
  rule) and secret `RELEASE_APP_PRIVATE_KEY`. All other
  jobs use `GITHUB_TOKEN`. The same app token merges the release PR and the Dependabot PRs that
  release something. Forks without the app fall back to `GITHUB_TOKEN`; there a maintainer
  closes and reopens the release PR to run the checks, and merges it by hand. Rejected: a personal access token (tied
  to one account, expires) and a ruleset bypass (release PRs would merge unchecked).

## Repository settings this relies on

Set once by an admin:

- **Settings → General → Releases: enable release immutability.** Published releases, their
  assets and their tags can then not be changed or deleted.
- **Settings → Actions → General → Workflow permissions:** read-only `GITHUB_TOKEN` by
  default, and **allow GitHub Actions to create and approve pull requests** (release-please
  opens the release PR with the App token, or `GITHUB_TOKEN` as fallback).
- **Settings → Rules → Rulesets → New tag ruleset** `release tags`, target `v*`, enforcement
  active, rules **Restrict updates** and **Restrict deletions**, bypass list empty (or
  repository admins only, to delete a failed draft's tag). Leave creation unrestricted:
  release-please creates the tag with the App token (or `GITHUB_TOKEN`).
- **Branch ruleset on `main`:** require pull requests and the CI checks, so every release
  commit went through review.
- **The release app and `main`:** the ruleset must let the app squash-merge the release PR with
  green checks and no approving review (today: 0 required approvals). Requiring a review, code
  owner review or last-push approval stops the automatic merge; do not add the app as a bypass.
- **Label `hold`** (from [`labels.yml`](../.github/labels.yml), which nothing syncs): create it.
- **Packages:** `mysium-finance-server` and `mysium-finance-web` on ghcr.io are public and
  linked to this repository, with the repository granted write access (Package settings →
  Manage Actions access) so `GITHUB_TOKEN` can push.
