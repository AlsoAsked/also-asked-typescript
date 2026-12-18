# Changelog

All notable changes to this project that its users need to know about are documented in this file. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.3] - 2026-12-18

### Changed

- Built against contract-v7.0.7, whose only change is to the options tables of the developer docs. The SDK's
  behaviour is the same as in 2.0.2.

## [2.0.2] - 2026-12-18

### Fixed

- A wait bounded by `waitTimeout` no longer throws when the time left isn't a whole number of milliseconds.

## [2.0.1] - 2026-12-18

### Fixed

- The packaging check now loads the packed tarball from its own directory instead of resolving the workspace package.

## [2.0.0] - 2026-12-17

### Added

- A `logger` option that receives one diagnostic string per attempt, retry or response. It never receives keys or
  bodies, and errors it throws are ignored.
- Per-call `requestTimeout`, `maxRetries` and `maxRetryWait` overrides on every method.
- `fetch` as an alias of `httpClient`; passing both raises `ConfigurationError`. Both accept any fetch-compatible
  function, typed as the exported `FetchLike`.
- `dangerouslyAllowBrowser`, to construct the client in tests that run under jsdom or happy-dom.

### Changed

- **Breaking:** The client refuses to construct where a browser-like `window` and `document` exist, because an API key
  must never reach a browser. Pass `dangerouslyAllowBrowser: true` in tests that need it.
- **Breaking:** `requestTimeout` now defaults to 130,000 ms for every operation (it was 30,000 ms except for a
  synchronous one-term `performSearch`) and covers the whole attempt, body included.
- **Breaking:** The webhook request form caps the body at 32 MiB by default, down from 1 GiB. Pass `maxBodyBytes` for
  larger deliveries, or use the raw-bytes form, which has no cap.
- **Breaking:** Webhook bodies created through API v1 raise `WebhookMalformedBodyError`. `WebhookFormat.V1` is
  removed, and `WebhookEvent.eventId` is a `string` (it was `string | null`).
- **Breaking:** `Account`, `Search`, `SearchPage`, `SearchSummary`, `Query`, `Result` and `WebhookEvent` are classes
  instead of interfaces.
- **Breaking:** Unknown option names passed to the client, a method or `verifyWebhook` raise an error instead of being
  ignored, and options of the wrong type raise `ConfigurationError`. `startSearch` rejects `waitTimeout`.
- **Breaking:** A base URL whose last path segment is `v1` is refused.
- **Breaking:** `waitTimeout` must be finite; `Infinity` raises `InvalidArgumentError`.
- **Breaking:** A `2xx` response or signed webhook body that starts with a UTF-8 byte order mark is refused.
- **Breaking:** When the deadline or wait timeout cuts short the wait after a `429`, the call raises `APITimeoutError`
  instead of `RateLimitError`.
- **Breaking:** An error from `performSearch` after the search was created is no longer retryable. Its message says to
  call `waitForSearch` instead, so you don't pay for a second search.
- A retried `deleteSearch` that gets `not_found` no longer sends a confirming `GET` before succeeding.
- A poll that keeps getting `429` without `Retry-After` now backs off up to 8 seconds instead of retrying about
  every second.
- `Retry-After` accepts all three HTTP date formats.
- Error messages name request IDs or the Ray ID without timestamps.
- The examples handle unknown outcomes and long waits the way a real program needs to.

### Removed

- **Breaking:** `close()`; the client holds no connections, so there is nothing to close.
- **Breaking:** `isDeleted` on `Search` and `SearchSummary`; use `deleted`.

### Fixed

- Webhook verification checks the headers and timestamp before it reads the body or verifies the signature, and an
  out-of-window delivery is no longer described as authentic.
- `verifyWebhook` is stricter about signing keys, headers and malformed bodies.
- A `429` response is always a `RateLimitError`, whatever error code its body carries.
- After a lost response, `performSearch` and `startSearch` no longer take an unrelated error as proof that no search
  exists.
- `waitForSearch` with `waitTimeout: 0` checks the search once instead of failing without a request.
- Errors after a lost response keep the Ray ID, credits, rate limit and `Retry-After` of the last response.
- Unusable headers, out-of-range integers, timestamps without an offset and unusable `Retry-After` values read as
  missing instead of being misread.
- An `UnknownEndpointError` message no longer repeats its advice.

## [1.0.1] - 2026-12-12

### Fixed

- An error for a call whose last attempt got no response now includes the last request ID in `requestId`.

## [1.0.0] - 2026-12-11

### Added

- Initial release.
