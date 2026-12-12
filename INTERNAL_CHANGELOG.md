# Internal changelog

The development history of this SDK: refactors, tests, tooling, CI and the other changes its users don't see. It
is written by hand, in the same commit as the change, in the format of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Anything a user of the SDK needs to know about goes in [CHANGELOG.md](CHANGELOG.md) instead.

## [Unreleased]

## [1.0.1] - 2026-12-12

### Changed

- `metaFields()` takes the call's request IDs and falls back to the last one when the response that raised the error
  has none, or there is no response, as CONTRACT.md defines `requestId` ("the last value in `requestIds`"). Every
  caller passes them, and the deadline `APITimeoutError` uses it too. A unit test in `transport.test.ts` covers a `500`
  then a reset; it failed before the fix. No conformance scenario asserts it, and the PHP SDK 2.0.0 had the same gap
  (fixed in 2.0.1).
- The conformance submodule moves to contract-v1.1.23, whose snippet tooling also fills and records the tables of
  this SDK's page in the developer docs, with the runtime's `fetch` as the `httpClient` default. Its scenarios gate
  some cases on runtime conditions that this runner doesn't know, so it runs them as before. Nothing in this SDK
  changes.
- The conformance submodule moves to contract-v1.1.20, whose snippet tooling also fills and records the developer
  docs' shared tables of SDKs and methods. Nothing in this SDK changes.
- The conformance submodule moves to contract-v1.1.19. The new `docs:check` task (in `mise run check`, and a CI
  step after the lint) clones the spec repo and lists the developer docs blocks the next docs sync changes; it fails
  only on a docs marker whose example region is gone.
- Every example that turns retries off says why, because readers and the developer docs copy examples as the
  recommended setup: `iterate-searches` says to keep the default in production, `retry-loop` that its loop does the
  retrying, and `configuration` (and so the README) what `maxRetries: 0` does. `bulk-search` and the BullMQ
  `queue_job` no longer turn them off: their mock sessions never needed it, and a bulk or queued job should let the
  SDK retry.

## [1.0.0] - 2026-12-11

### Added

- The README and `llms.txt` say a webhook body can be hundreds of megabytes and that Express answers a body over the
  parser's `limit` with a 413, and show the webhook route with its own `express.raw` before a global `express.json()`.
- The conformance contract is pinned at v1.1.17, which describes the conformance trace this SDK already writes.
- The conformance contract is pinned at v1.1.16, and the in-process conformance run writes the normalised `trace` of each
  passed result (elapsed virtual time, the requests in order with their virtual time, each step's outcome), which the
  cross-SDK review compares; `InProcessFetch` logs each request for it.
- The CodeQL workflow (`actions` and `javascript-typescript`), committed when the repo went public.
- `@example` blocks in the doc comments of every operation, `fromEnv`, `newIdempotencyKey`, `verifyWebhook` (both
  forms), `signWebhookForTesting`, `sampleWebhookBody` and `isAlsoAskedError`.
- `scripts/run-handlers.ts`, which has the mock server deliver a valid, tampered, stale, empty,
  other-environment and large webhook to the Express, Fastify, Hono, Next.js and Workers handlers. CI runs it with
  the examples, and the release verify job runs the Express handler. It also checks that each handler queued
  the valid and the large event and ignored the one from the other environment.
- An index of every example in `examples/README.md`, and `yarn lint` checks that every example file is in it and
  that each `@example` block of the doc comments type-checks.
- The full CI: `lint`, `check`, `conformance and coverage` (every scenario in process and
  through the mock server, the results check, the examples and the coverage floors of 90 % overall and 100 % for
  the webhook, retry and error files), `package` on Node.js 22.12.0, 24 and 26 (unit tests, in-process scenarios,
  the brand and CommonJS checks, the Jest 30 project and the quick start), `runtimes` (Node.js, Bun, Deno and
  Cloudflare Workers through Miniflare), and the sandbox smoke suite.
- `release.yml`: build, verify, attest, a hosted publish job that only stages the tarball on npm, `finish-npm`
  behind the `npm-finish` environment, and a post-publish check. No job can publish directly.
- `scripts/check-package.ts`, the allow-list and version check of the packed tarball.
- Twenty-one runnable examples with their expected output, the webhook handlers for Express, Fastify, Hono,
  Next.js and Workers, a BullMQ job and the serverless examples, in `examples/` as a separate project.
- The README, `llms.txt`, the Jest 30 CommonJS project, the plain-JavaScript quick start of the packaging test,
  and the memory budget script.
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

- The README follows the new template of the conformance contract (v1.1.18): eleven short sections
  led by tasks, about 60 % of the length. The network and timeout notes, the blocking times, the large-body figures, the
  webhook delivery facts, the framework table and the retry, rate-limit, serverless and queue-job recipes leave it for
  the SDK's docs page and `examples/`; the supported versions and the release verification move to SECURITY.md.
- Every runnable README block is still an example region. New: `core/search-options.ts`, `core/catch-errors.ts`,
  `core/configuration.ts` and `core/sign-webhook.ts`, each in `scripts/run-examples.ts` with its expected output.
  `core/idempotency-key.ts` reads as the README's recipe, and the Express webhook handler has its deploy notes above
  the region, so the README shows the handler without them.
- `llms.txt` is removed, with its mention in the `fmt` task: nothing in this repo read it but the snippet sync.
- SECURITY.md states the deprecation rule of plan section 4.9, as the PHP SDK's does: deprecated in a minor release,
  removed only in a later major and at least six months later. It said one minor release.
- The conformance submodule moves from contract-v1.1.17 to the contract-v1.1.18 tag, which holds this template, its
  README check and the mock sessions of the new examples.
- Fixes from the pre-release review, each with a test:
  - `verifyWebhook` dispatches on its first argument and then validates the signing key, so an unset key is a
    `ConfigurationError`, missing headers are an `InvalidArgumentError` naming `headers`, and an `ArrayBuffer` body
    is told to wrap itself in a `Uint8Array`.
  - A success body is no longer parsed for its typed error status, so it is parsed once, by the decoder.
  - A retried DELETE confirms a typed `not_found` after any earlier attempt that had no response, a 5xx or a 409,
    whatever order a 429 came in (`contract-v1.1.14` adds the case `after-lost-response-then-429`).
  - `SearchWaitTimeoutError` carries the POST's metadata when the first gap ends the wait, carries none when the
    last poll got no response, and ends at the bound even if a timer fires early.
  - An attempt's timeout is read from the controller, so an injected `fetch` that rejects with its own abort error
    still gives `APITimeoutError`.
  - A base URL with a query or fragment and a `requestTimeout` of zero are refused; a `null` search input is an
    `InvalidArgumentError`; `startSearch` ignores a `waitTimeout`; `iterateSearches` validates its arguments when it
    is called; a signal's own reason is what a cancelled call rejects with; `fromEnv()` treats an environment it
    can't read (Deno without `--allow-env`) as unset.
  - A `signal` that is `null` or isn't an `AbortSignal` (checked by shape, so another realm's passes) is one
    `InvalidArgumentError` on every call; a wait that ends before its first attempt keeps the last request IDs in
    its message; `startSearch`'s docs name its 20-minute default bound; and the headers are a literal object under a
    range suppression instead of `Object.fromEntries`.
  - The mirrored `asyncRetry` flag, the repeated `metaOf` and `identityOf`, the second conflict-budget check and the
    IPv6 loopback pattern are gone.
- A wait that ends while a response body is being read keeps that response's request ID, Ray ID and credits on its
  error; `verifyWebhook` on a request whose body was already read is an `InvalidArgumentError` that says to verify
  first; a base URL with a user name or password is a `ConfigurationError`; and `mise run release vX.Y.Z` runs the
  contract's release script.
- The conformance submodule moves to `contract-v1.1.12`, which doesn't run `wire/compressed-body-short#gzip-no-trailer` for
  TypeScript, so `conformance-skips.json` is empty.
- `validateTerms` rejects a sparse array, and the coverage floor names `request-errors.ts` again; the agent notes now
  ask for an `INTERNAL_CHANGELOG.md` entry with each change.
- `validateTerms` checks every term with `every` and a type predicate and returns the caller's array, which
  `searchBody` copies before sending.
- The development history moved from `CHANGELOG.md` to this file. `CHANGELOG.md` now lists only the changes users of the SDK need to know about, starting with "Initial release".
- The webhook and idempotency messages take their durations from the defaults, and unused reply fields
  are gone.
- The search call's state is owned by `SearchState`, whose methods are the only writers, and the search-only
  parts of a request sit in a `SearchCall` instead of seven fields on every spec. An attempt is a `whole`,
  `partial` or `none` result rather than two nullable fields, and every error a request can end with is built by
  `RequestErrors`. Argument validators, the User-Agent, the JSON cut-off scan and byte joining moved into modules
  of their own (`arguments.ts`, `user-agent.ts`, `json-scan.ts`, `bytes.ts`). `ClientOptions` properties are
  `readonly`, like `SearchOptions`.
- A redirect's `UnexpectedResponseError` no longer carries a `null` `cause`.
- `yarn lint` and `mise run fmt` check and regenerate the `llms.txt` snippets as well as the README's; `llms.txt`'s
  Express handler had drifted from the README's.
- The unit tests are grouped by subject (`retry-policy`, `webhooks`, `errors`, `configuration`, `transport`,
  `search-wait`), share their account, signing key, clock value and local server in `tests/unit/support.ts`, and
  no test sets another's hit counter. The conformance runner is split into setup, steps and checks, and the scripts
  share one Yarn launcher, one mock-server launcher and `util.parseArgs`.
- The retry loop is split from the transport. A request is an immutable `RequestSpec` plus the `Exchange` that
  owns its retry state; `Transport` sends one attempt, `RetryLoop` decides and builds the errors, and the client
  reads neither's internals. Error fields are typed per class, so a field the class doesn't declare is a compile
  error; `SearchWaitTimeoutError` and `SearchDeletedError` no longer carry `requestIds` and `rayIds`.
- Test seams reach a client only through `withSeams` in `src/client.ts`, which the package doesn't export. The
  `Symbol.for` key, the mutable webhook clock and the inspection registry are gone, and signing lives in
  `src/internal/signing.ts`.
- `close()` does nothing: the client holds no connections, so a shared client stays usable after any caller closes
  it.
- `SearchOptions` fields are `readonly`, and `coordinates` are copied, so `error.searchInputs` can't be changed
  through the caller's object.
- The Next.js and Workers examples are packages of their own, `examples/nextjs` and `examples/workers`, with
  `next.config.ts` and Wrangler configurations. The memory budget decodes through the packed tarball and runs in
  the release verify job, not on every push. `finish-npm` runs only after verify and attest passed.
- The 100 % coverage list now covers signing, the test helpers, v1 webhook decoding, the retry loop, the search
  flow and error construction, and its floors come from `COVERAGE_FLOOR` and `COVERAGE_CRITICAL_FLOOR`.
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

- A 409 on `POST /search` is waited out as the idempotency conflict only when its JSON `status` is
  `idempotency_key_in_progress`; any other 409 (HTML, no `status`, another `status`) is never retried and ends in
  `ApiError` 409, or in `SearchOutcomeUnknownError` with the generic message after an earlier ambiguous attempt
  (`contract-v1.1.15`).
- `SearchOutcomeUnknownError.cause` is again the last response's own error (`ServerError`, `UnexpectedResponseError`
  and so on); only a transport error from an injected `fetch` is copied down to its name, message and code.
  `verifyWebhook` accepts a `Uint8Array` made in another realm.
- `scripts/api-break.ts` takes the highest tag below the release by SemVer, so a release candidate never stands for
  its release, and never fails a major release. A unit test runs it against a fixture repository.
- The `@example` check reads the names table and fails when a name has no documented declaration; the
  `SearchSummary.isDeleted` example shows a summary, `maxRetryWait` and `waitForSearch` state their worst cases
  correctly, and the yamllint step lints only tracked files.
- The release verify job runs `scripts/api-break.ts`, which compares the API reports with the previous release
  tag's (report only until a stable tag is the baseline), and `mise run lint` runs yamllint on `.yarnrc.yml`.
- `@example` blocks on the client constructor and the model helpers (`isComplete`, `isDeleted`, `isSuccess`,
  `resultsDepthFirst`); `yarn lint` fails when an operation or helper of the names table has none. The doc
  comments give every call's worst-case blocking time and say a generated key is lost on cancellation.
- A poll that fails after a lost `POST /search` raises its own error (`NotFoundError`, `ServerError` or
  `SearchWaitTimeoutError`) instead of `SearchOutcomeUnknownError`, which only a POST can raise.
- A `waitTimeout` that is `NaN` or negative is an `InvalidArgumentError`, and a timer longer than `setTimeout`
  allows (2^31 - 1 ms) is clamped instead of firing at once.
- An injected `fetch` that followed a redirect gives `UnexpectedResponseError`, and the request an injected `fetch`
  attaches to its error no longer reaches `util.inspect` of ours, so the API key can't show there.
- A `Map` of headers gives `WebhookVerificationError` (401) and a `Uint16Array` body gives `InvalidArgumentError`.
- Coverage counts `src/index.ts` too; only the locale constants are excluded.
- The `verifyWebhook` doc example answers 2xx and logs a `WebhookMalformedBodyError`, and the BullMQ example no
  longer uses `import.meta.main`, which Node.js 22.12 lacks.
- `package.json` files keep the layout Yarn writes, so `yarn install` in CI no longer leaves a Biome
  formatting difference.
- The conformance submodule is at `b29858b`, whose names table lists this stub's proposed names, so the names
  check passes.
- The README no longer says the API refuses cross-origin browser requests (both API hosts allow them). It says
  the SDK is for server-side use and an API key must never reach a browser.
- The conformance submodule moved to 234d219, the commit the contract-v1.0.0 tag names.
- A key or `userAgentSuffix` with a character `fetch` can't put in a header is a `ConfigurationError` at
  construction, not a lost connection that ends in `SearchOutcomeUnknownError`.
- A compressed 2xx body counts as a cut-off transfer when a scan of its brackets and strings shows the JSON
  document unfinished, wherever it stops. A complete body that isn't JSON is an `UnexpectedResponseError`, and
  is no longer retried. A decoder bug is rethrown instead of being reported as the server's fault.
- A repeated webhook header that the server joined into one string verifies through the plain-object form, as it
  does through `Headers`. `maxBodyBytes` must be a non-negative integer, so `NaN` no longer turns the cap off, and
  a parsed Express request gets the `express.raw()` hint instead of a `TypeError`.
- Error messages name the endpoint without its query string, and the delete confirmation encodes its search ID.
- `llms.txt` says to check `APITimeoutError` before `APIConnectionError`, the `waitForSearch` doc describes the
  real poll schedule, and `sampleWebhookBody()` says its event is from `live`.
- The Workers `User-Agent` token is `workers/unknown` also under `nodejs_compat`.
- The conformance runner checks the requests of a cancel scenario, accepts only the aborted signal's own reason
  as the cancel, and runs the raw webhook vectors with repeated headers as lists and as Node joins them.
- The coverage variables must be a number from 0 to 100; an empty or invalid value no longer turns the gate off.
