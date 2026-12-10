# AlsoAsked TypeScript SDK

Package `alsoasked`, import `alsoasked`. The TypeScript and JavaScript client for the
[AlsoAsked API](https://developers.alsoasked.com) v1.1.

Status: pre-release; names may change before 1.0.0. `1.0.0-beta.1` is the first beta. Until 1.0.0 it is the
version npm installs, so pin `alsoasked@1.0.0-beta.1` if you need a reproducible install.

## Install

```sh
npm install alsoasked
```

Needs Node.js 22.12 or later, Bun, Deno or Cloudflare Workers. TypeScript 5.0 or later for the types. It has no
dependencies and ships ES modules and CommonJS.

Create a sandbox key at <https://alsoasked.com/developer/keys> (any plan) and set `ALSOASKED_API_KEY`.

```ts
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
```

Server-side use only (Node.js, Bun, Deno and Cloudflare Workers): an API key must never reach a browser.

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
results costs one credit at depth 1 or 2 and four at depth 3, and `fresh: true` charges every term. The server
trims each term and merges terms that are equal afterwards, so match a query to its term by `query.term`.
`query.status` and `query.isSuccess` are the only signals for why a query has no questions, and a `success`
query can still have none.

## Configuration

`new AlsoAskedClient(apiKey, options)` and `AlsoAskedClient.fromEnv(options)` take the same options. Live or
sandbox comes from the key's prefix; `environment` only checks it, and `client.environment` reads it. Durations
are in milliseconds.

| Option | Default |
|---|---|
| `environment` | From the key: `aa-live-` is live, `aa-sandbox-` is sandbox |
| `baseUrl` | From the key; `fromEnv()` also reads `ALSOASKED_BASE_URL` |
| `requestTimeout` | 130,000 ms for a synchronous `performSearch`, 30,000 ms for everything else |
| `maxRetries` | 2 |
| `maxRetryWait` | 60,000 ms |
| `httpClient` | The global `fetch` |
| `userAgentSuffix` | None |

Every optional input also takes `undefined`, which counts as leaving it out. A client is immutable and safe to
share. Language and region codes are case-sensitive and are the API's codes (`iw`, not `he`, for Hebrew), so use
the `Language` and `Region` constants. A request body over 8 MB gets an HTML 413, raised as `APIError`.

## Errors

Every error extends `AlsoAskedError`. `instanceof` works on every class even when an app loads both the ESM and
the CommonJS copy of the package, and `isAlsoAskedError()` checks for the base class. Add a default branch: a later
version can add an error class.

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
  const search = await AlsoAskedClient.fromEnv().performSearch(['how to grow broad beans', '']);
  console.log(`Search ${search.id} is ${search.status}`);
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

The SDK retries what is safe to retry. To retry yourself, a queue redelivery or a cron re-run, pass the same
`idempotencyKey` and the same terms in the same order: the server returns the search it already made, without
charging again, for 24 hours. A key reused for a different search gets `IdempotencyKeyMismatchError`.

<!-- snippet: safe_resend -->
```ts
import { AlsoAskedClient, SearchOutcomeUnknownError } from 'alsoasked';

const terms = ['When to plant out broad beans?'];
// Production: leave `maxRetries` at its default; 0 shows the unknown outcome at once.
const client = AlsoAskedClient.fromEnv({ maxRetries: 0 });

let search;
try {
  search = await client.performSearch(terms);
} catch (error) {
  if (!(error instanceof SearchOutcomeUnknownError)) {
    throw error;
  }
  console.log('Outcome unknown; resending with the same key');
  // The same terms in the same order, the same options and the key, before `error.retryBefore`.
  search = await client.performSearch(error.searchInputs.terms, {
    ...error.searchInputs.options,
    idempotencyKey: error.idempotencyKey,
  });
}
console.log(`Search ${search.id}: ${search.status}`);
```

Create the key before your own loop, so every attempt carries it.

<!-- snippet: retry_loop -->
```ts
import { setTimeout as sleep } from 'node:timers/promises';
import { AlsoAskedClient, APIError, SearchOutcomeUnknownError } from 'alsoasked';

const terms = ['When to plant out broad beans?'];
const client = AlsoAskedClient.fromEnv({ maxRetries: 0 });
const idempotencyKey = client.newIdempotencyKey();

let search;
for (let attempt = 0; search === undefined; attempt += 1) {
  try {
    search = await client.performSearch(terms, { idempotencyKey });
  } catch (error) {
    const unknown = error instanceof SearchOutcomeUnknownError;
    if (attempt === 2 || !(unknown || (error instanceof APIError && error.retryable))) {
      throw error;
    }
    console.log(
      unknown
        ? `Attempt ${attempt + 1} had an unknown outcome; resending with the same key`
        : `Attempt ${attempt + 1} failed; retrying`,
    );
    await sleep(2 ** attempt * 10); // Production: seconds, not milliseconds.
  }
}
console.log(`Search ${search.id}: ${search.status}`);
```

## Queue jobs

Store the idempotency key with the job when you queue it, and pass it on every run, so a redelivered job gets the
same search back.

<!-- snippet: queue_job -->
```ts
import { fileURLToPath } from 'node:url';
import { AlsoAskedClient } from 'alsoasked';
import { type Queue, Worker } from 'bullmq';

interface SearchJob {
  readonly terms: readonly string[];
  readonly idempotencyKey: string;
}

/** Runs a stored search; a redelivered job passes the same key, so the search is replayed, not repeated. */
async function runSearch(job: SearchJob): Promise<string> {
  const client = AlsoAskedClient.fromEnv({ maxRetries: 0 });
  const search = await client.performSearch(job.terms, { idempotencyKey: job.idempotencyKey });
  return `${search.id}: ${search.status}`;
}

/** Creates the key before queueing and stores it with the job; `jobId` also de-duplicates the add. */
async function enqueue(queue: Queue<SearchJob>, terms: readonly string[]): Promise<void> {
  const idempotencyKey = AlsoAskedClient.fromEnv().newIdempotencyKey();
  await queue.add('search', { terms, idempotencyKey }, { jobId: idempotencyKey });
}

// In your worker process:
//   const connection = { host: 'localhost', port: 6379 };
//   new Worker<SearchJob>('searches', (job) => runSearch(job.data), { connection });
//   await enqueue(new Queue<SearchJob>('searches', { connection }), ['When to plant out broad beans?']);
export { enqueue, runSearch, Worker };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The example scenario answers this one direct call.
  const idempotencyKey = AlsoAskedClient.fromEnv().newIdempotencyKey();
  console.log(await runSearch({ terms: ['When to plant out broad beans?'], idempotencyKey }));
}
```

## Webhooks

Verify the delivery inside the request handler, then queue the event's search ID. Never queue the raw request: a
queue that lags more than 5 minutes fails the timestamp check after the 2xx has already stopped the retries. Read
the signing key from `ALSOASKED_WEBHOOK_SIGNING_KEY`. One key signs live and sandbox events, so ignore an event
whose `environment` isn't the one your app is set up for; a v1 body has no `environment`, so accept it only for a
search your app made.

A delivery can be hundreds of megabytes (a 1,000-term depth-3 search is about 250 MB), and Express's body parsers answer
a body over their `limit` with a 413 before your handler runs: `express.raw()` and `express.json()` both take 100 kB
by default. If your app already parses JSON for every request with `app.use(express.json())`, the webhook route never
sees the raw bytes, and the global parser rejects a large delivery. Register the webhook route with its own
`express.raw({ type: 'application/json', limit: '1gb' })` **before** the global parser, so the global parser skips it:

```ts
app.post('/webhooks/alsoasked', express.raw({ type: 'application/json', limit: '1gb' }), webhookHandler);
app.use(express.json()); // After the webhook route: the route above has already answered.
```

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
        console.log(`Queued search ${event.search.id}`);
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

| Framework | How it reads the body | Body-size setting |
|---|---|---|
| [Express](examples/webhooks/express/server.ts) | `express.raw({ type: 'application/json', limit })` | `raw` takes 100 KB by default |
| [Fastify](examples/webhooks/fastify/server.ts) | A scoped `addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit })` | `bodyLimit` is 1 MiB by default |
| [Hono](examples/webhooks/hono/server.ts) | `verifyWebhook(context.req.raw, key)` | None; the SDK's cap of 1 GiB applies |
| [Next.js App Router](examples/nextjs/app/api/webhooks/alsoasked/route.ts) | `verifyWebhook(request, key)` | A proxy buffers 10 MB; raise `experimental.proxyClientMaxBodySize`. Vercel Functions take 4.5 MB |
| [Cloudflare Workers](examples/workers/src/webhook.ts) | `verifyWebhook(request, key)` | 100 MB on Free and Pro, 128 MB of memory; can't be raised |

Answer `WebhookVerificationError` with 401, `WebhookMalformedBodyError` with a 2xx and a log line, and
`WebhookBodyTooLargeError` with 413. The request form refuses a `Content-Length` above `maxBodyBytes` (1 GiB by
default) before it reads, and counts the bytes of a chunked body while it reads, so it never buffers a body past
the cap. The raw-bytes form has no cap, because you already hold the body, and it needs the bytes exactly as
received, so pass `express.raw()`'s body, not parsed JSON.

AlsoAsked waits 30 seconds in total for the whole delivery, so answer fast, with an empty body. A handler that
answers after 30 seconds may still have received the event, and it is sent again with the same `eventId`. There are
up to 10 attempts over about 45 minutes, each with a new timestamp and signature and a body rebuilt from the
current search state, so dedupe on `eventId`, process idempotently on `search.id` plus `search.status`, and branch
on `event.search.status`, never on the header event type. Your endpoint needs a valid certificate from a public CA
with its full chain, and redirects aren't followed. Regenerating the signing key replaces it at once for every
endpoint; the retries cover the change. A 250 MB body needs about 67 Mbit/s to arrive in 30 seconds, so for
searches that large use `notifyWebhooks: false` and poll.

Test your own handler with `signWebhookForTesting` from `alsoasked/testing`: a valid, a tampered, a stale and an
other-environment event.

## Rate limits

The API allows 200 requests per rolling 5 minutes per API key and per IP address; errors, retries and polls count.
Every response's `meta.rateLimit` has `limit`, `remaining` and `resetAt` (the end of the window, not a retry
time). A 429 is retried when its `Retry-After` is within `maxRetryWait`; otherwise `RateLimitError` carries
`retryAfter`, in milliseconds. `iterateSearches` at `count: 100` reads at most about 20,000 searches per 5 minutes.
About 50 searches started together use the whole budget, because a multi-term search takes about 4 requests.

<!-- snippet: rate_limits -->
```ts
import { AlsoAskedClient, RateLimitError } from 'alsoasked';

// `maxRetryWait` is the longest 429 `Retry-After` the client sleeps for; 0 turns the wait off.
const client = AlsoAskedClient.fromEnv({ maxRetryWait: 60_000 });

try {
  const account = await client.getAccount();
  const { rateLimit } = account.meta;
  if (rateLimit !== undefined) {
    console.log(`${rateLimit.remaining} of ${rateLimit.limit} requests left`);
  }
  console.log(`Credits: ${account.credits}`);
} catch (error) {
  if (error instanceof RateLimitError) {
    console.log(`Rate limited; retry after ${(error.retryAfter ?? 0) / 1000} seconds`);
  }
  throw error;
}
```

In serverless handlers set `maxRetryWait: 0` and pass a `signal`; `maxRetryWait` only stops 429 sleeps, so
timeouts and 5xx retries still take up to about 2.5 minutes per call under the defaults. In a handler, prefer
`startSearch` and a webhook to `performSearch`.

## Large bodies

A 1,000-term search is about 67 MB at depth 2 and about 250 MB at depth 3. Decoding the generated 1,000-term
depth-3 body (4.5 MB of JSON) takes about 0.06 seconds and about 54 MiB through the client on Node.js 24; plan for
about twelve times the body's size, and raise `--max-old-space-size` if a body of hundreds of megabytes doesn't
fit the default heap (`mise run memory` records the figure). A response has no cap; the webhook request form reads
at most `maxBodyBytes`. Large bodies don't fit a Worker: use `notifyWebhooks: false` and poll with `waitForSearch`, as the
bulk example does.

## Blocking times

The worst case to the last response headers, with the defaults, from the contract's retry rules: each attempt can use
its `requestTimeout`, then a backoff or a `maxRetryWait` sleep.

| Call | Worst case to the last response headers |
|---|---|
| `getAccount`, `listSearches`, `getSearch`, `deleteSearch` | About 2.5 minutes |
| `startSearch`, its POST (and up to 15 seconds of 409 retries) | About 2.8 minutes, and 20 minutes in total at most |
| `performSearch` with one term, its POST | About 4.2 minutes |
| `performSearch` and `waitForSearch`, the whole call | 20 minutes (`waitTimeout`) |

Reading a large body adds time that only the 30-second gap limit and your `signal` bound, per gap: a `getSearch` on
a large search has no total bound without a `signal`. `waitTimeout` covers body reads. Bound a call in total with
`signal: AbortSignal.timeout(ms)`. Cancelling neither stops nor refunds a search, and an auto-generated key is lost
on a cancel unless you made it first. `performSearch` starts asynchronously, and polls, when `requestTimeout` or
`waitTimeout` is below about 100 seconds; an `AbortSignal` can't be read ahead of time.

<!-- snippet: timeouts_and_cancellation -->
```ts
import { AlsoAskedClient, APITimeoutError, SearchOutcomeUnknownError } from 'alsoasked';

const terms = ['When to plant out broad beans?'];
const client = AlsoAskedClient.fromEnv();
// Created before the call, so it survives a timeout or a cancel.
const idempotencyKey = client.newIdempotencyKey();

// Production: leave `requestTimeout` at its default; 1 ms exercises the timeout path here.
const impatient = AlsoAskedClient.fromEnv({ requestTimeout: 1, maxRetries: 0 });
try {
  await impatient.getAccount();
} catch (error) {
  if (error instanceof APITimeoutError) {
    console.log(`Timed out after ${error.attempts} attempt`);
  }
}
try {
  await impatient.performSearch(terms, { idempotencyKey });
} catch (error) {
  if (error instanceof SearchOutcomeUnknownError) {
    console.log(
      `Outcome unknown; the error carries the key: ${error.idempotencyKey === idempotencyKey}`,
    );
  }
}

// A signal cancels a call; it doesn't stop or refund a search, and the key still identifies it.
const search = await client.performSearch(terms, {
  idempotencyKey,
  signal: AbortSignal.timeout(120_000),
});
console.log(`Search ${search.id}: ${search.status}`);
```

For serverless handlers see [the Next.js route](examples/nextjs/app/api/searches/route.ts) and
[the Worker](examples/workers/src/serverless.ts): `startSearch`, `maxRetryWait: 0` and a webhook.

## Network

The SDK uses the runtime's `fetch`, sends `redirect: 'manual'`, never follows a redirect (a 3xx is an
`UnexpectedResponseError`) and never sets `Accept-Encoding`, so the runtime negotiates and decodes compression.
Proxy and CA settings come from the runtime: Node.js's `fetch` ignores `HTTPS_PROXY` unless you pass a `fetch`
with an undici `ProxyAgent` (or run with `NODE_USE_ENV_PROXY=1` on Node.js 24), and it trusts Node's bundled CA
store, which `NODE_EXTRA_CA_CERTS` extends. To change any of that, pass your own `fetch` as `httpClient`: it
supplies only the transport, and the SDK sets the URL, headers, `redirect: 'manual'` and its own `AbortSignal` on
every request. On Node.js, a `requestTimeout` above 300,000 ms needs an injected `fetch` with a custom undici
`Agent`, because Node's built-in `fetch` has its own 300-second header timeout. The example
[custom-http-client.ts](examples/core/custom-http-client.ts) shows the injection.

## Verifying a release

Releases carry an npm provenance statement and a GitHub build attestation. Check a downloaded tarball with
`gh attestation verify` (gh 2.102.0 or later):

```sh
gh attestation verify alsoasked-1.0.0-beta.1.tgz \
  --repo AlsoAsked/also-asked-typescript \
  --signer-workflow AlsoAsked/also-asked-typescript/.github/workflows/release.yml
```

Builds run on AlsoAsked's own runners, so `--deny-self-hosted-runners` rejects them. npm's provenance names the
hosted job that staged the upload and covers that job only; the GitHub attestation covers the build.

## Support policy

The 1.x SDK targets the AlsoAsked API v1.1; this file was last checked against the changelog on 2026-12-09.
Dropping a Node.js version after its end of life is a minor release (Node.js 22 after 2027-04-30). Only the latest
major gets fixes. Semantic versioning applies from 1.0.0: a breaking change is a new major, and a deprecated name
keeps working for one minor before removal. Report security problems as [SECURITY.md](SECURITY.md) says.

## Links

- [API reference](https://developers.alsoasked.com) and its [llms.txt](https://developers.alsoasked.com/llms.txt)
- [Examples](examples/) and this repo's [llms.txt](llms.txt)
- [Changelog](CHANGELOG.md)
