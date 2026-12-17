# Changelog

All notable changes to this project that its users need to know about are documented in this file. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `logger` takes human-readable request diagnostics without the API key.
- Every method accepts per-call `requestTimeout`, `maxRetries` and `maxRetryWait` overrides.
- `fetch` is accepted as an alias of `httpClient`; passing both raises `ConfigurationError`.

### Changed

- The `isDeleted` helper is gone from `Search` and `SearchSummary`; use `deleted`.
- Server-supplied response text and headers are returned as received instead of being rewritten or redacted.
- `requestTimeout` now covers each attempt through reading its body, as the runtime's `fetch` applies it.
- `Retry-After` and `Date` accept the three HTTP-date forms, and rate-limit header numbers use JavaScript numbers.
- Base URLs are parsed with the standard URL parser.
- Webhook events are always `v1.1`; a body created through API v1 raises `WebhookMalformedBodyError`.
- A bound or deadline gives `SearchWaitTimeoutError` while waiting on a known search, `SearchOutcomeUnknownError`
  after an ambiguous search start, and `APITimeoutError` otherwise; a 429 sleep cut by a bound is an `APITimeoutError`.
- A typed `not_found` on a retried `deleteSearch` after a lost response or 5xx counts as success without a confirming
  `GET`.
- The client refuses to run in a browser, where an API key must never be exposed.
- Unknown option names passed to the client, a call or `verifyWebhook` now raise an error instead of being ignored.
- An error from `performSearch` after the search was created is no longer retryable. Its message says to call
  `waitForSearch` instead, so you don't pay for a second search.
- The constructor refuses more invalid base URLs, such as a `/v1` path, an empty port, or plain `http` to a remote host.
- Runtime options of the wrong type raise `ConfigurationError`, and `fromEnv({ baseUrl })` no longer reads
  `ALSOASKED_BASE_URL`.
- The examples now handle unknown outcomes and long waits the way a real program needs to.
- Response decoding uses standard JSON number and timestamp handling.
- Response compression is left to the runtime's HTTP stack.

### Fixed

- Webhook verification checks the headers and timestamp before the signature or reading the request body.
- A poll that keeps getting `429` now backs off up to 8 seconds instead of retrying about every second.
- A response field of the wrong type decodes as missing instead of failing the whole response.
- Every `429` is a `RateLimitError`, and a status of 600 or above is no longer retried as a server error.
- After a lost response, `performSearch` and `startSearch` no longer read an unrelated error as proof that no search
  exists.
- `waitForSearch` with `waitTimeout: 0` now checks the search once instead of failing without a request.
- Errors after a lost response keep the Ray ID, credits, rate limit and `Retry-After` of the last response.
- Ray IDs from Cloudflare error bodies are recorded when the `CF-Ray` header is missing.
- Late sleeps during `409` conflicts and `429`s raise the right error and never send an extra `POST`.
- `verifyWebhook` is stricter about signing keys, headers and malformed bodies.
- Unusable headers, timestamps and `Retry-After` values are treated as missing instead of misread.
- A `2xx` with a `Content-Encoding` that `fetch` can't decode raises `UnexpectedResponseError`.
- An `UnknownEndpointError` message no longer repeats its advice.

## [1.0.1] - 2026-12-12

### Fixed

- An error for a call whose last attempt got no response now includes the last request ID in `requestId`.

## [1.0.0] - 2026-12-11

### Added

- Initial release.
