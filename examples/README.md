# Examples

Every example is one complete program or handler. The directory is a separate project with its own `yarn.lock`, so
framework dependencies stay out of the SDK's manifest and lockfile, and it installs the packed SDK tarball, not the
source. Next.js and Cloudflare Workers code sits below it and is type-checked with their own `tsconfig.json`.

To check them all from the repo root, run `yarn examples` (type-checks them all against the tarball), then
`node scripts/run-examples.ts` (runs the core examples against mock sessions and compares their output with
`expected/`) and `node scripts/run-handlers.ts` (delivers signed webhooks from the mock server to each handler).

To run one by hand, set `ALSOASKED_API_KEY` to a sandbox key and run `node core/<name>.ts` from this directory.

## Operations and helpers

| Example | Shows |
|---|---|
| [core/quickstart.ts](core/quickstart.ts) | The README quick start: `fromEnv()`, `performSearch`, every question per term |
| [core/get-account.ts](core/get-account.ts) | `credits`, `planCredits`, `payAsYouGoCredits` and `meta.rateLimit` |
| [core/perform-search.ts](core/perform-search.ts) | One term, with every search input set |
| [core/search-options.ts](core/search-options.ts) | A search with a language, a region and a depth |
| [core/start-and-wait.ts](core/start-and-wait.ts) | `startSearch`, then `waitForSearch` with `waitTimeout` |
| [core/get-search.ts](core/get-search.ts) | `getSearch`, then `resultsDepthFirst()` to print every question |
| [core/delete-search.ts](core/delete-search.ts) | `deleteSearch` |
| [core/list-searches.ts](core/list-searches.ts) | One page, paced by `meta.rateLimit` |
| [core/iterate-searches.ts](core/iterate-searches.ts) | The whole history, resuming after a `RateLimitError` on page N |
| [core/verify-webhook.ts](core/verify-webhook.ts) | Raw bytes and headers, no framework |
| [core/sign-webhook.ts](core/sign-webhook.ts) | A sample webhook body signed for a test of your handler |
| [core/idempotency-key.ts](core/idempotency-key.ts) | `newIdempotencyKey()`, created once and passed each time the job runs |
| [core/custom-http-client.ts](core/custom-http-client.ts) | An injected `fetch`, with redirects still off |
| [core/configuration.ts](core/configuration.ts) | `fromEnv()` with client options |

## Error handling

| Example | Shows |
|---|---|
| [core/handle-errors.ts](core/handle-errors.ts) | One branch per error class, `requestId`, `rayId` and `retryable` |
| [core/catch-errors.ts](core/catch-errors.ts) | The few branches most code needs, ending with the base class |
| [core/safe-resend.ts](core/safe-resend.ts) | `SearchOutcomeUnknownError`, resent with `error.idempotencyKey` before `retryBefore` |
| [core/retry-loop.ts](core/retry-loop.ts) | Your own retry loop, with the key created outside it |
| [core/rate-limits.ts](core/rate-limits.ts) | `maxRetryWait`, `RateLimitError.retryAfter` and pacing from `meta.rateLimit` |
| [core/timeouts-and-cancellation.ts](core/timeouts-and-cancellation.ts) | `requestTimeout`, an `AbortSignal`, and the key still known after a cancel |
| [core/wait-timeout.ts](core/wait-timeout.ts) | `SearchWaitTimeoutError`, then `waitForSearch(id)` again |

## Workloads

| Example | Shows |
|---|---|
| [jobs/bullmq/job.ts](jobs/bullmq/job.ts) | A BullMQ job that keeps the idempotency key with the job |
| [nextjs/run-serverless.ts](nextjs/run-serverless.ts) | Calls the serverless route below the way Next.js does, with a `Request` |
| [nextjs/app/api/searches/route.ts](nextjs/app/api/searches/route.ts) | The same, as a Next.js route |
| [workers/src/serverless.ts](workers/src/serverless.ts) | The same, as a Cloudflare Worker, with [wrangler.serverless.jsonc](workers/wrangler.serverless.jsonc) |
| [core/bulk-search.ts](core/bulk-search.ts) | About 1,000 terms in batches, paced by `meta.rateLimit` |
| [core/testing.ts](core/testing.ts) | Your own code tested with an injected `fetch` and a signed webhook |

## Webhook handlers

Each answers 401 to `WebhookVerificationError`, a 2xx and a log line to `WebhookMalformedBodyError` and 413 to
`WebhookBodyTooLargeError`, ignores an event from the other environment, queues `event.search.id` and reads its key
from `ALSOASKED_WEBHOOK_SIGNING_KEY`.

| Example | Shows |
|---|---|
| [webhooks/express/server.ts](webhooks/express/server.ts) | The README handler: Express with `express.raw()` |
| [webhooks/fastify/server.ts](webhooks/fastify/server.ts) | A scoped parser that keeps the JSON body as bytes |
| [webhooks/hono/server.ts](webhooks/hono/server.ts) | The request overload on `@hono/node-server` |
| [nextjs/app/api/webhooks/alsoasked/route.ts](nextjs/app/api/webhooks/alsoasked/route.ts) | The request overload in a Next.js route, and [next.config.ts](nextjs/next.config.ts) |
| [workers/src/webhook.ts](workers/src/webhook.ts) | The request overload in a Worker, with [wrangler.webhook.jsonc](workers/wrangler.webhook.jsonc) |

`expected/` holds the output each core example must print against its mock session.
