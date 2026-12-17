# Changelog

All notable changes to this project that its users need to know about are documented in this file. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-12-17

### Added

- `logger` takes human-readable request diagnostics with delays in whole milliseconds; it never receives the API key,
  a webhook signing key, a request body or a response body, and exceptions it throws are caught and dropped. An async
  logger is not awaited and its rejections are dropped; a throwing logger never hides a created search or loses its
  idempotency key.
- `dangerouslyAllowBrowser` allows construction in a browser-like environment such as jsdom or happy-dom; it is
  off by default and must never be enabled in browser code.
- Every method accepts per-call `requestTimeout`, `maxRetries` and `maxRetryWait` overrides.
- `fetch` is accepted as an alias of `httpClient`; passing both raises `ConfigurationError`.
- `httpClient` and `fetch` accept any fetch-compatible function, without requiring runtime-specific properties such as
  Bun's `preconnect`.
- `FetchLike` is exported as the type of `httpClient` and `fetch`.

### Breaking

- **Breaking:** `close()` is removed. The client holds no connections and is safe to share, so there is nothing to
  close.
- **Breaking:** `WebhookFormat.V1` is removed. Every webhook event is `v1.1`; a body created through API v1 raises
  `WebhookMalformedBodyError`.
- **Breaking:** `WebhookEvent.eventId` is a non-null `string` (it was `string | null`).
- **Breaking:** The model types `Account`, `Search`, `SearchPage`, `SearchSummary`, `Query`, `Result` and
  `WebhookEvent` are now classes rather than interfaces; `ResponseMeta`, `Coordinates` and `RateLimit` remain
  interfaces.
- **Breaking:** The `isDeleted` helper is gone from `Search` and `SearchSummary`; use the `deleted` field.
- **Breaking:** The client refuses to construct where a browser-like `window` and `document` exist unless
  `dangerouslyAllowBrowser: true` is passed, because an API key must never reach a browser.
- **Breaking:** `requestTimeout` now defaults to 130,000 ms for every operation and bounds the whole attempt:
  connecting, waiting for the headers and reading the body. It was 30,000 ms for non-synchronous requests and covered
  only the wait for headers. The post-headers 30-second body inactivity rule still applies only to gaps between body
  bytes after the headers arrive.
- **Breaking:** The webhook request form's default `maxBodyBytes` is now 32 MiB (33,554,432 bytes), down from 1 GiB.
  Pass `maxBodyBytes` for a larger event or use the raw-bytes form, which has no cap.
- **Breaking:** A bound or deadline gives `SearchWaitTimeoutError` while waiting on a known search,
  `SearchOutcomeUnknownError` after an ambiguous search start, and `APITimeoutError` otherwise; a 429 sleep cut by a
  bound is an `APITimeoutError`.
- **Breaking:** A typed `not_found` on a retried `deleteSearch` after a lost response or 5xx counts as success without
  a confirming `GET`.
- **Breaking:** An error from `performSearch` after the search was created is no longer retryable. Its message says to
  call `waitForSearch` instead, so you don't pay for a second search.
- **Breaking:** Unknown option names passed to the client, a call or `verifyWebhook` now raise an error instead of
  being ignored; `startSearch` rejects `waitTimeout`.
- **Breaking:** The constructor refuses more invalid base URLs, such as a `/v1` last segment, and runtime options of
  the wrong type raise `ConfigurationError`.
- **Breaking:** A `2xx` or signed webhook body that starts with a UTF-8 byte order mark is now refused instead of
  accepted.

### Changed

- `Retry-After` and `Date` accept the three HTTP-date forms, and rate-limit header numbers use JavaScript numbers.
- `Retry-After` seconds use the standard integer parser: an overflowing value counts as unparsable.
- Base URLs are parsed with the standard URL parser.
- The examples now handle unknown outcomes and long waits the way a real program needs to.
- Response decoding uses standard JSON number and timestamp handling.
- Response compression is left to the runtime's HTTP stack.
- Error messages name request IDs or the Ray ID without timestamps.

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
- An error's body excerpt keeps a leading byte order mark instead of stripping it.
- Late sleeps during `409` conflicts and `429`s raise the right error and never send an extra `POST`.
- `verifyWebhook` is stricter about signing keys, headers and malformed bodies; an out-of-window delivery is no longer
  described as authentic.
- Unusable headers, timestamps and `Retry-After` values are treated as missing instead of misread.
- A `2xx` with a `Content-Encoding` that `fetch` can't decode raises `UnexpectedResponseError`.
- An `UnknownEndpointError` message no longer repeats its advice.

## [1.0.1] - 2026-12-12

### Fixed

- An error for a call whose last attempt got no response now includes the last request ID in `requestId`.

## [1.0.0] - 2026-12-11

### Added

- Initial release.
