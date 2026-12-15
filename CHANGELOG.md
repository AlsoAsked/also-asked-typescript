# Changelog

All notable changes to this project that its users need to know about are documented in this file. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- An error `performSearch` raises once the search exists (a poll failed after the POST's `2xx`; the error has
  `searchId`) now has `retryable` `false` whatever its class, because calling `performSearch` again would create and
  charge a second search. Its message says so after the class's message: "Search … was created. To keep waiting for
  it, call `waitForSearch("…")`; don't perform it again." The class, `statusCode` and `type` are unchanged, and
  `waitForSearch` and every other call keep the class's own `retryable`. A `NotFoundError` (the search is gone) keeps
  its own message without that sentence.
- An `UnknownEndpointError` no longer ends its message with advice about the base URL's version path of the SDK's own:
  the API's message already says to include the API version, so the sentence appeared twice.
- The examples handle what a real program meets. The bulk search waits the default 20 minutes for each batch, keeps a
  batch that is still running and moves on, and sends a batch with an unknown outcome once more with the same key. The
  Next.js and Workers handlers take the caller's `Idempotency-Key` header, return the key, and answer an unknown
  outcome or their own time limit with `503`, so the caller sends the same request again. `performSearch` no longer
  makes a key inline, which protected nothing.
- `close()` now closes the client: every later call raises `ConfigurationError` before sending anything.
- The constructor refuses more base URLs, as written and never trimmed: one with surrounding whitespace, an empty
  path segment, a last segment of `v1` (the message points at `/v1.1`), a non-ASCII host, an empty port
  (`https://host:/v1.1`, not the scheme's default) or one outside 1–65535, or plain `http` to a host other than
  `localhost`, `[::1]` and `127.x.y.z`. A `waitTimeout` must be finite.

### Fixed

- A status of 600 or above is no longer treated as a 5xx: it isn't retried, and an untyped or unknown-typed response
  is an `APIError` with `retryable` `false`. Only 500 through 599 are 5xx.
- `bodyExcerpt` keeps a leading UTF-8 byte order mark as a code point instead of stripping it. A `2xx` body that
  starts with one still fails to decode as `UnexpectedResponseError`.
- A timestamp whose offset conversion falls outside `0001-01-01T00:00:00Z` through `9999-12-31T23:59:59Z` now decodes
  as missing (the Unix epoch, or `null` for a nullable field), like any other unusable timestamp.
- A typed `409` `idempotency_key_in_progress` sleep that returns late past `startSearchConflictBudget`, `waitTimeout`
  or the deadline now sends no further `POST /search` and raises `SearchOutcomeUnknownError` with the 409 message.
  That message is now used whenever the last response was that typed `409`, including when a later attempt got no
  response, instead of only when the conflict sleep was cut.
- An error now records a Cloudflare JSON error body's `ray_id` as a Ray ID when the response has no usable `CF-Ray`
  header, including redirects and every attempt of a retried request. `rayIds` lists one per attempt in order; `rayId`
  and the message use the last. A 2xx body's `ray_id` is ignored, and an empty, comma-joined or non-string `ray_id`
  counts as absent.
- A poll's `429` without a usable `Retry-After` now waits longer after each one in a row (about a second, doubling up
  to 8 s) instead of about a second every time, which sent about 1,600 requests in a 20-minute wait against a limit
  of 200 per 5 minutes. A poll's `429`s still don't count against `maxRetries`.
- The GET that confirms a retried `deleteSearch` after a `not_found` is now retried like any GET, with its own
  `maxRetries` budget, so a `500` or a reset on it no longer turns a deletion that worked into `NotFoundError`.
- `verifyWebhook` raises `WebhookMalformedBodyError` for a signed body whose `event_id` or `id` isn't a JSON string
  (`12345`, or a null `event_id`), instead of returning an event with an empty or missing ID.
- After a lost response, `performSearch` and `startSearch` raise `SearchOutcomeUnknownError` for a typed error body
  on a status that doesn't carry it. Only a `400` `invalid_body`, a `402` `insufficient_credits` and a typed `422`
  prove that no search exists; an `invalid_body` on a `503` or an `insufficient_credits` on a `404` used to look
  like proof and hide the key you need to resend.
- An `X-RateLimit-Limit`, `X-RateLimit-Remaining` or `X-AlsoAsked-Credits` header above 2^53 - 1, or an
  `X-RateLimit-Reset` after 9999-12-31T23:59:59Z, now counts as missing, so `meta.rateLimit` or `meta.credits` is
  absent. An out-of-range reset gave an `Invalid Date` in `resetAt` before, and `X-AlsoAsked-Credits` no longer
  accepts a negative number.
- A `2xx` response with a `Content-Encoding` the runtime's `fetch` doesn't decode (anything but `gzip`, `deflate`,
  `br` or `zstd`) now raises `UnexpectedResponseError`, which names the encoding, whatever the body holds.
- An error for a call whose last attempt got no response now carries the `rayId`, `credits`, `rateLimit` and
  `retryAfter` of the request's last response, as the contract says, instead of `undefined`: an `APITimeoutError` or
  `APIConnectionError` after a `500` or a `429`, a `SearchOutcomeUnknownError` after a `500` then a lost response, and
  the `SearchWaitTimeoutError` of a wait that ends after an answered attempt. They come from that one response, so a
  field it lacks stays `undefined` even when an earlier response had it.
- A call whose wait timeout passes while a `429`'s sleep returns late now raises that `RateLimitError` instead of an
  `APITimeoutError`.
- `waitForSearch` with a `waitTimeout` of `0` now sends one GET and returns the search if it is complete, instead of
  raising `SearchWaitTimeoutError` without a request.
- Every `429` is now a `RateLimitError`, whatever its body's type; `type` keeps the body's own.
- `Retry-After` is clamped to 0 … 365 days whatever its length, an HTTP date must be a valid IMF-fixdate with the
  right weekday, and it is measured against the local clock when the response's `Date` isn't one.
- A repeated `X-Request-Id` or `CF-Ray` header, which `fetch` joins with a comma, now counts as missing, and
  `Idempotent-Replayed` is read as true in any ASCII case and with spaces or tabs around it.
- A timestamp field that isn't an RFC 3339 date-time with a zone (`Z` or an offset) now decodes as missing instead
  of being read in local time, and a response body that starts with a byte order mark is unparsable.
- `startSearch` is no longer bounded by the 20-minute wait default, and the first GET of `waitForSearch` isn't capped
  by `waitTimeout`. A `SearchOutcomeUnknownError` at a deadline carries the last attempt's error as its `cause`.
- `verifyWebhook` refuses a signing key that starts or ends with a control character, a byte order mark or another
  character outside printable ASCII, treats a header that is empty after trimming as missing, and raises
  `WebhookMalformedBodyError` for a body that starts with a byte order mark. A v1 body keeps every query of a
  successful search, and keeps a top-level result that only looks like a nested one.
- The constructor refuses base URLs the URL parser would change into another path: a backslash anywhere, a `.` or
  `..` segment (including `%2e` forms), a control character anywhere, or a raw path that parses to `/` or `/v1`.
  Runtime option values of the wrong type now raise `ConfigurationError` instead of defaulting (`maxRetries`,
  `userAgentSuffix`) or throwing a `TypeError` (`baseUrl`). `AlsoAskedClient.fromEnv({ baseUrl })` doesn't read
  `ALSOASKED_BASE_URL` at all, so Deno without `--allow-env` no longer asks for permission for it.
- `newIdempotencyKey()` raises `ConfigurationError` after `close()` like every other call, and `iterateSearches()`
  refuses `page` or `count` set to `null` with `InvalidArgumentError`, as `listSearches()` does (only `undefined`
  takes the default).
- A timeout that ends a call before its first attempt (`performSearch` with `waitTimeout: 0`, for example) now says
  "No request was sent, POST /search." instead of reporting a last attempt sent now.
- `performSearch` and `waitForSearch` take `meta.replayed` only from the POST's response, never from a poll's
  `Idempotent-Replayed` header; a poll contributes the rest of `meta`. A `SearchWaitTimeoutError` or
  `SearchDeletedError` raised from a `200` response now carries its `retryAfter`.
- `UnexpectedResponseError.location` is present only for a `3xx` redirect, so a decode failure on a `2xx` with a
  `Location` header no longer reports one.
- `SearchOutcomeUnknownError.searchInputs.options` holds only the search options that were sent: unknown JavaScript
  keys, `idempotencyKey`, `waitTimeout` and `signal` are left out, and `coordinates` copies only `latitude` and
  `longitude`.
- `verifyWebhook` still raises `WebhookBodyTooLargeError` when a body reader's `cancel()` rejects after the cap is
  crossed. An injected `httpClient` that returns a value other than a `Response` now raises a `TypeError` at once
  for other requests, or `SearchOutcomeUnknownError` with the `TypeError` as its cause for a search POST that may
  have been sent, instead of retrying it as a connection failure or crashing while reading the reply.
- A sleep or timer longer than 2^31 − 1 ms is split into consecutive timers instead of being clamped and firing
  early. A timestamp with invalid RFC 3339 numeric offset components (`+00:60`, `+00:99`, for example) decodes as
  missing instead of being converted to another instant.

## [1.0.1] - 2026-12-12

### Fixed

- An error for a call whose last attempt got no response, such as an `APITimeoutError` after a `500`, now carries the
  last request ID the call saw in `requestId`, as its doc comment says, instead of `undefined`. So does the
  `APITimeoutError` of a call that a deadline ends.

## [1.0.0] - 2026-12-11

### Added

- Initial release.
