# Security policy

## Reporting a vulnerability

Please report a security problem privately, not in a public issue. Either:

- email <service@alsoasked.com>, or
- use GitHub's private vulnerability reporting, where the repository has it turned on (the "Report a vulnerability"
  button on the repository's Security tab).

Tell us what you found, how to reproduce it, and which version or commit it affects.

## What happens next

- We acknowledge your report within 3 working days.
- We send you our assessment within 10 working days.
- We aim to fix the problem and disclose it within 90 days of your report, and we agree the disclosure date with you.

## Supported versions

Only the latest major version gets fixes. Version 1 targets the AlsoAsked API v1.1, last checked against the API's
changelog on 2026-12-09.

Semantic versioning applies from 1.0.0: a breaking change is a new major. Dropping a Node.js version that has reached
its end of life is a minor release; Node.js 22 is dropped after 2027-04-30.

A public name is deprecated only in a minor release, with `@deprecated` and a Deprecated entry in the CHANGELOG that
names the replacement. It is removed only in a later major, at least six months after the deprecation.

## Verifying a release

Releases carry an npm provenance statement and a GitHub build attestation. Check a downloaded tarball with
`gh attestation verify` (gh 2.102.0 or later):

```sh
gh attestation verify alsoasked-1.0.0-beta.1.tgz \
  --repo AlsoAsked/also-asked-typescript \
  --signer-workflow AlsoAsked/also-asked-typescript/.github/workflows/release.yml
```

Builds run on AlsoAsked's own runners, so `--deny-self-hosted-runners` rejects them. npm's provenance names the hosted
job that staged the upload and covers that job only; the GitHub attestation covers the build.
