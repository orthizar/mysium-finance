# Security policy

This app holds financial data. Please report vulnerabilities privately, never in a public
issue, discussion or pull request.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: the **Security** tab of this repository, then
**Report a vulnerability**
([direct link](https://github.com/orthizar/mysium-finance/security/advisories/new)).
The report and the discussion stay private until an advisory is published.

Please include the version or commit, your deployment setup (compose, reverse proxy, OIDC
provider), steps to reproduce and the impact you see. Use synthetic data only; never attach
real bank statements or personal data.

## What to expect

| Step | Target |
| --- | --- |
| Acknowledgement | within 3 working days |
| First assessment (accepted or not, severity) | within 7 days |
| Fix released, critical or high | within 30 days |
| Fix released, medium or low | in the next regular release |

This is a volunteer project, so these are targets, not guarantees. You will be kept up to
date in the advisory. Once a fix is released, a GitHub Security Advisory is published (with a
CVE where it applies) and you are credited unless you ask not to be.

## Supported versions

Only the latest minor release gets security fixes. Upgrade to it before reporting, if you
can. Older versions are not patched.

## Scope

A self-hosted app that stores bank statements and bookings, so in scope is anything that
lets someone read or change data they should not, in particular:

- authentication and authorisation: OIDC sign-in, the user allow-list, sessions
- per-device ingest tokens (iOS share-sheet uploads): issuance, revocation, leakage, use
  beyond their purpose
- cross-user data access, and the backend token reaching the browser
- file handling: PDF parsing, uploads, ZIP expansion (path traversal, decompression bombs)
- injection (SQL, command, template, XSS) and SSRF
- the published container images and the release pipeline (supply chain)

Out of scope: vulnerabilities that need an already compromised host, database or OIDC
provider; missing hardening of your own reverse proxy or TLS; denial of service by an
authenticated user of your own instance; findings from automated scanners without a
demonstrated impact.

## Verifying releases

Release images are built in GitHub Actions and published with signed build provenance and an
SBOM. How to verify an image before you deploy it is described in
[docs/releasing.md](docs/releasing.md).
