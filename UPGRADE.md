# Upgrading from 1.x to 2.0

This guide covers the breaking changes in the TypeScript SDK 2.0. Every change is also listed in
[CHANGELOG.md](CHANGELOG.md).

## Remove `close()`

The client holds no connections and is safe to share, so `close()` is gone. Delete calls to it and the code that
treated the client as closed. A call already in progress still finishes as before.

## Update model typing

The model types `Account`, `Search`, `SearchPage`, `SearchSummary`, `Query`, `Result` and `WebhookEvent` are classes
rather than interfaces; `ResponseMeta`, `Coordinates` and `RateLimit` remain interfaces. Type-only imports keep
working; construct models through the client rather than object literals.

Use the `deleted` field instead of the removed `isDeleted` helpers on `Search` and `SearchSummary`.

## Webhook format and event IDs

`WebhookFormat.V1` is gone. Every verified webhook event is `v1.1`, and a body created through API v1 (one without
`event_id`) raises `WebhookMalformedBodyError`. Update any `switch` on `event.format` and remove comparisons with
`'v1'`.

`WebhookEvent.eventId` is always a `string`; remove null checks and fallbacks. If you receive a v1 body from an old
integration, verify it with the v1 API's handler and route it separately.

## Timeouts and bodies

`requestTimeout` now defaults to 130,000 ms for every operation and bounds the whole attempt, including connect,
response headers and reading the body. It used to default to 30,000 ms for non-synchronous operations and bounded only
the wait for headers. If you relied on the old 30-second default, pass `requestTimeout: 30_000`; if you relied on an
unbounded body read, set a larger `requestTimeout` or bound the call with a `signal`. The post-headers 30-second body
inactivity rule still applies only to gaps between body bytes after the response headers arrive.

The webhook request form's default `maxBodyBytes` is now 32 MiB (33,554,432 bytes) instead of 1 GiB. Pass a larger
`maxBodyBytes` for large searches, or use the raw-bytes overload, which has no cap.

## Browser guard and new options

The client refuses to construct in a browser unless you pass `dangerouslyAllowBrowser: true`. That option exists for
tests running in jsdom or happy-dom; never enable it in browser code, where an API key would be exposed. The new
`logger` option receives request diagnostics without keys or bodies, formats delays in whole milliseconds and has its
exceptions caught and dropped. An async logger is not awaited, and a rejection from its returned promise is dropped.
`FetchLike` is exported as the type of `httpClient` and `fetch`.

## Option validation

Unknown client, call and webhook option names now raise an error instead of being ignored, and `startSearch` rejects
`waitTimeout` (a started search has no wait bound). Check for misspelt options and remove `waitTimeout` from
`startSearch` calls. Runtime options of the wrong type raise `ConfigurationError`, and more invalid base URLs are
refused.

## Error and message changes

- An error from `performSearch` after the search was created is no longer retryable; its message points to
  `waitForSearch`.
- A bound or deadline raises `SearchWaitTimeoutError` for a known search, `SearchOutcomeUnknownError` after an
  ambiguous start, and `APITimeoutError` otherwise; a 429 sleep cut by a bound is an `APITimeoutError`.
- A typed `not_found` on a retried `deleteSearch` after a lost response or 5xx counts as success without a confirming
  `GET`.
- `Retry-After` seconds use the standard integer parser; an overflowing value is unparsable.
- Error messages name request IDs or the Ray ID without timestamps, and an out-of-window webhook is no longer called
  authentic.
- `httpClient` and `fetch` accept any fetch-compatible function, so custom wrappers no longer need to imitate the
  runtime's `fetch` type (for example Bun's `preconnect`).
