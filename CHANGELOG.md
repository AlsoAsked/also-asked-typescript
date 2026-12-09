# Changelog

All notable changes to this project are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The conformance runner: every scenario of the manifest runs in process on a virtual clock and, on one Node.js
  leg, through the mock server, with the webhook vectors in the raw and request forms. It writes the results
  file that `conformance/tools/check_results.py` compares with the manifest.
- Unit and property tests for the retry policy, `Retry-After`, webhook verification and the secret checks.
- A skips file with one entry, `wire/compressed-body-short#gzip-no-trailer`: Node's `fetch` doesn't report a gzip
  stream that ends without its trailer, so the SDK can't see it. The conformance repo should mark that case not
  applicable to TypeScript before 1.0.0.
- The client, replacing the stub: construction and `fromEnv()`, the eight methods over the global `fetch` with
  no dependencies, hand-written decoders, the response-class retry policy with idempotency keys, `performSearch`,
  `startSearch` and `waitForSearch` with the fixed poll schedule, `iterateSearches`, `verifyWebhook` with its
  web-request overload capped while it reads, and `signWebhookForTesting` with `sampleWebhookBody`.
- The conformance repo as a submodule at `conformance/`, with the shared `mise.toml` tools, `.editorconfig` and
  `.gitattributes` blocks, and the shared typos, rumdl and Vale checks in `mise run lint`.
- A signature-only stub of the v1 public surface: `AlsoAskedClient`, the models, the enum constants, the
  generated `Language` and `Region` constants, `verifyWebhook` with its web-request form, and
  `alsoasked/testing`. Every call throws; the error classes are complete, each with its own brand so
  `instanceof` works across the ESM and CommonJS copies.
- A dual ESM and CommonJS build with tsdown, the API reports in `etc/`, the package checks (publint, attw,
  size-limit), the names check against the conformance contract, the brand check of the packed tarball,
  consumer type-checks on TypeScript 5.0 to 7.0, and the README examples.
- CI jobs for the stub: `lint`, `check` (`mise run check`) and `package`, which loads the packed tarball from ESM
  and CommonJS on Node.js 22.12.0, 24 and 26, all gathered by `ci-passed`.
- A named `SearchInputs` type, with `terms` and `options`, for `SearchOutcomeUnknownError.searchInputs`. The
  conformance submodule is at `fc35551`, whose names table accepts this stub's names and lists `SearchInputs`.

### Changed

- `AlsoAskedClient.environment` is `Environment | null`: it is `null` when a custom `baseUrl` and a key prefix the
  SDK doesn't know leave the environment unknown.
- The names check lists the properties of an inline `options` object type only; a named options type lists its
  properties as members, as the contract's names table does.
- The conformance submodule is at `contract-v1.1.11`, the contract the Python pilot and PHP settled on.
- The package version is `1.0.0-beta.1`, the version the release uploads first. The package stays private until
  the owner's first upload.
- Vitest 5 with fast-check runs the tests; `yarn test` runs the unit tests and `yarn conformance` the scenarios.
  Biome turns off a few purely stylistic rules (`noTernary`, `noMagicNumbers`, `noContinue`, `noAwaitInLoops`,
  `useExportsLast`, `useThisInClassMethods`) and raises the size, complexity and parameter limits, each with its
  reason in `biome.jsonc`; the tests and scripts get a further list. The size limits fit the real client.

### Fixed

- `package.json` files keep the layout Yarn writes, so `yarn install` in CI no longer leaves a Biome
  formatting difference.
- The conformance submodule is at `b29858b`, whose names table lists this stub's proposed names, so the names
  check passes.
- The README no longer says the API refuses cross-origin browser requests (both API hosts allow them). It says
  the SDK is for server-side use and an API key must never reach a browser.

### Changed

- The conformance submodule moves to 234d219, the commit the contract-v1.0.0 tag will name.
