# Changelog

All notable changes to this project that its users need to know about are documented in this file. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- An `UnknownEndpointError` no longer ends its message with advice about the base URL's version path of the SDK's own:
  the API's message already says to include the API version, so the sentence appeared twice.

- The examples handle what a real program meets. The bulk search waits the default 20 minutes for each batch, keeps a
  batch that is still running and moves on, and sends a batch with an unknown outcome once more with the same key. The
  Next.js and Workers handlers take the caller's `Idempotency-Key` header, return the key, and answer an unknown
  outcome or their own time limit with `503`, so the caller sends the same request again. `performSearch` no longer
  makes a key inline, which protected nothing.

### Fixed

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

## [1.0.1] - 2026-12-12

### Fixed

- An error for a call whose last attempt got no response, such as an `APITimeoutError` after a `500`, now carries the
  last request ID the call saw in `requestId`, as its doc comment says, instead of `undefined`. So does the
  `APITimeoutError` of a call that a deadline ends.

## [1.0.0] - 2026-12-11

### Added

- Initial release.
