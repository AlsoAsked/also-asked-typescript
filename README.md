# AlsoAsked TypeScript SDK

Package `alsoasked`, import `alsoasked`. The TypeScript and JavaScript client for the
[AlsoAsked API](https://developers.alsoasked.com).

Status: pre-release; names may change before 1.0.0. This repository holds a signature-only stub: every call
throws, and nothing is published yet.

## Install

```sh
npm install alsoasked
```

Needs Node.js 22.12 or later, Bun, Deno or Cloudflare Workers. TypeScript 5.0 or later for the types.

Create a sandbox key at <https://alsoasked.com/developer/keys> (any plan) and set `ALSOASKED_API_KEY`.

```ts
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
```

## Quick start

<!-- snippet: quickstart -->
```ts
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const search = await client.performSearch('how to brew coffee', { language: 'en', region: 'gb' });

for (const query of search.queries) {
  console.log(query.term);
  if (!query.isSuccess) {
    console.log(`  status: ${query.status}`);
  }
  for (const result of query.resultsDepthFirst()) {
    console.log(`  ${result.question}`);
  }
}
console.log(`Credits left: ${search.meta?.credits ?? 'unknown'}`);
```

`performSearch` waits until the search is complete, typically 15 to 30 seconds. Each unique term without stored
results costs one credit at depth 1 or 2 and four at depth 3, and `fresh: true` charges every term.

## Configuration

`new AlsoAskedClient(apiKey, options)` and `AlsoAskedClient.fromEnv(options)` take the same options. Live or
sandbox comes from the key's prefix; `environment` only checks it. Durations are in milliseconds.

| Option | Default |
|---|---|
| `environment` | From the key: `aa-live-` is live, `aa-sandbox-` is sandbox |
| `baseUrl` | From the key; `fromEnv()` also reads `ALSOASKED_BASE_URL` |
| `requestTimeout` | 130,000 ms for a synchronous `performSearch`, 30,000 ms for everything else |
| `maxRetries` | 2 |
| `maxRetryWait` | 60,000 ms |
| `httpClient` | The global `fetch` |
| `userAgentSuffix` | None |

Every optional input also takes `undefined`, which counts as leaving it out. Language and region codes are
case-sensitive and are the API's codes (`iw`, not `he`, for Hebrew), so use the `Language` and `Region`
constants. A request body over 8 MB gets an HTML 413, raised as `APIError`.

## Errors

Every error extends `AlsoAskedError`. `instanceof` works on every class even when an app loads both the ESM and
the CommonJS copy of the package, and `isAlsoAskedError()` checks for the base class.

<!-- snippet: handle_errors -->
```ts
import {
  AlsoAskedClient,
  APIConnectionError,
  APIError,
  APITimeoutError,
  AuthenticationError,
  BadRequestError,
  ConfigurationError,
  IdempotencyKeyMismatchError,
  InsufficientCreditsError,
  InsufficientPlanError,
  InvalidArgumentError,
  isAlsoAskedError,
  MethodNotAllowedError,
  NotFoundError,
  RateLimitError,
  SearchDeletedError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
  ServerError,
  UnexpectedResponseError,
  UnknownEndpointError,
  ValidationError,
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';

function explain(error: unknown): string {
  if (error instanceof AuthenticationError) {
    return 'Check ALSOASKED_API_KEY.';
  }
  if (error instanceof InsufficientPlanError) {
    return 'The plan has no API access.';
  }
  if (error instanceof InsufficientCreditsError) {
    return 'Not enough credits.';
  }
  if (error instanceof BadRequestError) {
    return 'The request body was not valid JSON.';
  }
  if (error instanceof NotFoundError) {
    return 'The search is not in the search history.';
  }
  if (error instanceof UnknownEndpointError) {
    return 'Check the base URL ends with /v1.1.';
  }
  if (error instanceof MethodNotAllowedError) {
    return `Allowed: ${error.allow ?? 'unknown'}.`;
  }
  if (error instanceof ValidationError) {
    return error.fieldErrors
      .map((fieldError) => `${fieldError.field}: ${fieldError.message}`)
      .join('; ');
  }
  if (error instanceof IdempotencyKeyMismatchError) {
    return 'The key was used for another search.';
  }
  if (error instanceof RateLimitError) {
    return `Retry after ${error.retryAfter ?? 0} ms.`;
  }
  if (error instanceof ServerError) {
    return 'Server error; no search was charged.';
  }
  if (error instanceof APIError) {
    return `HTTP ${error.statusCode} (${error.type ?? 'untyped'}).`;
  }
  if (error instanceof UnexpectedResponseError) {
    return `Unexpected HTTP ${error.statusCode}.`;
  }
  if (error instanceof APITimeoutError) {
    return 'Timed out.';
  }
  if (error instanceof APIConnectionError) {
    return 'No response.';
  }
  if (error instanceof SearchOutcomeUnknownError) {
    return `Resend with idempotencyKey ${error.idempotencyKey} before ${error.retryBefore.toISOString()}.`;
  }
  if (error instanceof SearchWaitTimeoutError) {
    return `Still running: wait for ${error.searchId ?? '?'}.`;
  }
  if (error instanceof SearchDeletedError) {
    return 'The search was deleted.';
  }
  if (error instanceof WebhookVerificationError) {
    return `Webhook refused: ${error.reason}.`;
  }
  if (error instanceof WebhookMalformedBodyError) {
    return 'Authentic webhook body that cannot be used.';
  }
  if (error instanceof WebhookBodyTooLargeError) {
    return `Webhook body over ${error.maxBodyBytes} bytes.`;
  }
  if (error instanceof InvalidArgumentError) {
    return `Invalid argument ${error.argument}.`;
  }
  if (error instanceof ConfigurationError) {
    return 'Check the client configuration.';
  }
  return 'An error this SDK version does not know.';
}

try {
  const account = await AlsoAskedClient.fromEnv().getAccount();
  console.log(`Credits: ${account.credits}`);
} catch (error) {
  if (!isAlsoAskedError(error)) {
    throw error;
  }
  console.log(explain(error));
  console.log(
    `requestId=${error.requestId ?? '-'} rayId=${error.rayId ?? '-'} retryable=${error.retryable}`,
  );
}
```

`retryable` says whether sending the exact call again is safe. It is false on `SearchOutcomeUnknownError`: call
`performSearch` again with the same terms in the same order, the same options and
`idempotencyKey: error.idempotencyKey` before `error.retryBefore`, so the search isn't charged twice.

## Retrying yourself

Create the idempotency key with `client.newIdempotencyKey()` before your retry loop and pass it as
`idempotencyKey` on every attempt. A resend with the same key and the same terms in the same order returns the
same search without charging again, for 24 hours.

## Queue jobs

Store the idempotency key with the job when you queue it, and pass it on every run, so a redelivered job gets the
same search back. The `queue_job` example (BullMQ) lands before 1.0.0.

## Webhooks

Verify the delivery inside the request handler, then queue the event's search ID. Read the signing key from
`ALSOASKED_WEBHOOK_SIGNING_KEY`, and ignore an event from the other environment, because one key signs live and
sandbox events.

<!-- snippet: webhook_express -->
```ts
import process from 'node:process';
import {
  AlsoAskedClient,
  verifyWebhook,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';
import express from 'express';

const client = AlsoAskedClient.fromEnv();
const signingKey = process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '';
const ourSearches = new Set<string>(); // IDs of the searches this app started, for v1 bodies.
const queue: string[] = []; // Stands in for your job queue.

const app = express();
app.post(
  '/webhooks/alsoasked',
  // The raw bytes, not parsed JSON. `raw` takes 100kb by default; depth-3 searches can be far larger.
  express.raw({ type: 'application/json', limit: '1gb' }),
  async (request, response) => {
    try {
      const event = await verifyWebhook(request.body, request.headers, signingKey);
      // A v1 body has no environment: accept it only for a search this app made.
      const ours = event.environment === client.environment;
      if (ours || (event.environment === null && ourSearches.has(event.search.id))) {
        queue.push(event.search.id); // Queue the search ID, never the raw request.
      }
      response.sendStatus(204);
    } catch (error) {
      if (error instanceof WebhookVerificationError) {
        response.sendStatus(401);
      } else if (error instanceof WebhookMalformedBodyError) {
        console.warn(`Unusable webhook body: ${error.message}`);
        response.sendStatus(204);
      } else {
        throw error;
      }
    }
  },
);
app.listen(Number(process.env['PORT'] ?? 3000));
```

| Framework | Body | Body-size setting |
|---|---|---|
| [Express](examples/webhooks/express/) | `express.raw({ type: 'application/json', limit })` | `raw` takes 100 KB by default |
| Fastify | A scoped `addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit })` | `bodyLimit` is 1 MiB by default |
| Hono | `verifyWebhook(c.req.raw, ...)` | The SDK's cap, 1 GiB by default |
| Next.js App Router | `verifyWebhook(request, ...)` | The SDK's cap, 1 GiB by default |
| Cloudflare Workers | `verifyWebhook(request, ...)` | 100 MB request bodies on Free and Pro; can't be raised |

The Fastify, Hono, Next.js and Workers handlers land in `examples/webhooks/` before 1.0.0. Answer
`WebhookVerificationError` with 401, `WebhookMalformedBodyError` with a 2xx and a log line, and
`WebhookBodyTooLargeError` with 413. AlsoAsked waits 30 seconds for the whole delivery, makes up to 10 attempts over
about 45 minutes, and sends a retry with the same `eventId`, so dedupe on `eventId`.

## Rate limits

The API allows 200 requests per 5 minutes per API key and per IP address. Every response's `meta.rateLimit` has
`limit`, `remaining` and `resetAt`. A 429 is retried when its `Retry-After` is within `maxRetryWait`; otherwise
`RateLimitError` carries `retryAfter` in milliseconds. In serverless handlers, set `maxRetryWait: 0` and pass a
`signal`.

## Large bodies

A 1,000-term search is about 67 MB at depth 2 and about 250 MB at depth 3. The webhook request form reads at most
`maxBodyBytes` (1 GiB by default). Large webhook bodies don't fit a Worker: use `notifyWebhooks: false` and
poll with `waitForSearch` instead.

## Blocking times

| Call | Worst case to the last response headers, with the defaults |
|---|---|
| `getAccount`, `listSearches`, `getSearch`, `deleteSearch` | About 2.5 minutes |
| `startSearch` | About 2.8 minutes |
| `performSearch` with one term, its POST | About 4.2 minutes |
| `performSearch` and `waitForSearch`, the whole call | 20 minutes (`waitTimeout`) |

Reading a large body adds time. Pass `signal: AbortSignal.timeout(ms)` to bound a call in total; cancelling
neither stops nor refunds a search.

## Network

The SDK uses the runtime's `fetch`, never follows redirects and never sets `Accept-Encoding`. Proxies and CA
certificates come from the runtime; to change them, pass your own `fetch` as `httpClient`. On Node.js, a
`requestTimeout` above 300,000 ms needs an injected `fetch` with a custom undici `Agent`. The SDK is for servers
only: the API refuses cross-origin browser requests, and an API key must never reach a browser.

## Verifying a release

Releases will carry npm provenance from the publish job and a build attestation. The `gh attestation verify`
command for each release goes here at 1.0.0.

## Support policy

The 1.x SDK targets API v1.1. Dropping a runtime that has reached its end of life is a minor release. Only the
latest major gets fixes. Report security problems as [SECURITY.md](SECURITY.md) says.

## Links

- [API reference](https://developers.alsoasked.com) and its [llms.txt](https://developers.alsoasked.com/llms.txt)
- [Examples](examples/)
- [Changelog](CHANGELOG.md)
