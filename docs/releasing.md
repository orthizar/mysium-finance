# Releasing

Releases are automated, immutable and verifiable. Nobody tags by hand.

## How a release happens

1. **Commits** land on `main` as [Conventional Commits](https://www.conventionalcommits.org/).
   `feat` bumps the minor version, `fix`/`perf`/`deps`/`security` the patch. A `!` or a
   `BREAKING CHANGE:` footer bumps the major, except before 1.0.0, where it bumps the minor.
2. **The release PR.** On every push to `main`, the `release-please` job of
   [`.github/workflows/release.yml`](../.github/workflows/release.yml) opens or updates a PR
   titled `chore: release X.Y.Z`. It bumps `version` in `packages/core`, `packages/server` and
   `packages/web` (one version for the whole repo), `.release-please-manifest.json`, and
   `CHANGELOG.md`. Review the changelog there; edit commit messages, not the changelog.
3. **Merging the release PR** makes release-please create the tag `vX.Y.Z` on the merge commit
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
5. **`publish` job** adds the `X.Y.Z` tag to each verified digest (it fails if the tag already
   points at another digest, so a re-run cannot move a version), writes `IMAGE:VERSION@DIGEST`
   to the run summary (a downstream deploy reads this line). It uploads to the draft
   release: one SBOM per image, `images.txt` (the image references with digests) and
   `checksums.txt` (SHA-256 of the other assets). It attests the assets, then publishes the release and marks it latest. From that moment the
   release, its assets and its tag can no longer change.

Everything runs in one workflow run. Only the release-please step uses a GitHub App token, with a
`GITHUB_TOKEN` fallback (so the release PR runs CI, see below); every other job uses `GITHUB_TOKEN`. The build is
deliberately not a separate `on: push: tags` workflow, so it never depends on which token
created the tag.

### If a release run fails

The tag and the draft exist, nothing is published. Fix the cause and use **Re-run failed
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
   tag. It also checks that the `X.Y.Z` tag still resolves to that digest;
3. pulls the server by digest and starts it against a Postgres service container (pinned by
   digest). It creates `finance_owner` and `finance_app` there (the backend refuses a superuser), runs the
   one-shot `migrate` command as the owner (the only step with that login), then starts the backend and the worker as
   `finance_app` with no migration variables. It requires the worker to be running, `/health` to answer, every migration shipped in the image to be recorded
   in `schema_migrations`, and `/v1/status` to refuse a call without the token and answer one with it;
4. pulls the web image by digest and requires `/signin` to answer 200.

If `verify` fails, the separate `report-failure` job (the only one with `issues: write`) opens an
issue "Release X.Y.Z failed verification" with the run link, or comments on the open one. A
published release cannot be edited or deleted: fix forward with a new release, and if the
image itself is bad, say so in the issue and do not deploy that digest. To re-check without a
new release, re-run the failed jobs of the release workflow run (within 30 days).

## Decisions

- **No `:latest` tag.** A mutable tag defeats immutable releases: what `:latest` means
  changes under the user, and a deploy cannot be reproduced from it. Deploy a version, and
  update it with the release PRs of your own deployment (Dependabot or Renovate can bump
  the pinned image). Images published before 0.3.0 may still carry an old `:latest`; it is
  no longer updated.
- **release-please** over semantic-release or changesets: it keeps a reviewable release PR
  (a human decides when to release), needs no Node toolchain in the repo, supports draft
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
  jobs use `GITHUB_TOKEN`. Forks without the app fall back to `GITHUB_TOKEN`; there a maintainer
  closes and reopens the release PR to run the checks. Rejected: a personal access token (tied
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
- **Packages:** `mysium-finance-server` and `mysium-finance-web` on ghcr.io are public and
  linked to this repository, with the repository granted write access (Package settings →
  Manage Actions access) so `GITHUB_TOKEN` can push.
