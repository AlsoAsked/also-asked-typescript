# AlsoAsked TypeScript SDK

The official TypeScript and JavaScript client for the [AlsoAsked API](https://developers.alsoasked.com). Give it a list
of terms and get back the People Also Ask questions for each one, as a tree of typed objects.

## Install

```sh
npm install alsoasked
```

Requires Node.js 22.12 or later, Bun, Deno or Cloudflare Workers, and TypeScript 5.0 or later for the types. The
package has no dependencies and ships ES modules and CommonJS. Use it on the server only: an API key must never reach a
browser.

## Quick start

Create an API key at <https://alsoasked.com/developer/keys> and set it as `ALSOASKED_API_KEY`. Start with a sandbox
key (`aa-sandbox-...`): any account can create one, and the sandbox API returns test results and uses separate sandbox
credits. A live key (`aa-live-...`) calls the live API, which needs a Pro plan.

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

Three things to know before you build on this:

- **`performSearch()` waits for the results**, typically 15 to 30 seconds. In a web request, use `startSearch()` and a
  [webhook](#webhooks) instead.
- **Every term has its own status.** A search with the status `success` can still hold a term with `no_results` or
  `error`, so check `query.isSuccess`.
- **Results are a tree.** Each question has the questions that appeared under it:

```text
Search          id, status, depth, language, region, createdAt
├─ meta         requestId, credits, rateLimit
└─ queries[]    one Query per term: term, status
   └─ results[]     Result: question, answerExcerpt, answerHref, answerPageTitle, aiOverview, position
      └─ results[]  the child questions, down to the search's depth
```

`resultsDepthFirst()` on a search, query or result walks the whole tree in one loop.

## What the client does

| Call | What it does |
|---|---|
| `performSearch(terms, options)` | Perform a search and wait until it is complete. Costs credits. |
| `startSearch(terms, options)` | Start a search and return at once. Costs credits. |
| `waitForSearch(searchId)` | Wait for a search you started, polling until it is complete. |
| `getSearch(searchId)` | Get a search and its results, in whatever state it is. |
| `listSearches({ page, count })` | Get one page of the search history, newest first. |
| `iterateSearches()` | Loop over the whole search history. |
| `deleteSearch(searchId)` | Delete a search from the search history. |
| `getAccount()` | Get the account, its plan and the credits left. |
| `verifyWebhook(rawBody, headers, signingKey)` | Check a webhook request is from AlsoAsked and read its event. |

Every call above has a doc comment with an example and every property is documented, so your editor (or your coding
assistant) shows the details where you need them.

## Search options

<!-- snippet: search_options -->
```ts
import { AlsoAskedClient, Language, Region } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const search = await client.performSearch(
  ['When to plant out broad beans?', 'How to grow broad beans?'],
  { language: Language.EN, region: Region.GB, depth: 3 },
);
console.log(`Search ${search.id}: ${search.status}`);
```

| Option | API default | What it does |
|---|---|---|
| `language`, `region` | `en`, `us` | Use the `Language` and `Region` constants: the codes are the API's own and case-sensitive. |
| `depth` | 2 | Levels of child questions, 1 to 3. |
| `fresh` | `false` | Fetch new results even when the API has stored results for a term. |
| `coordinates` | none | A `{ latitude, longitude }` to search from. |
| `notifyWebhooks` | `true` | Send webhook events for this search. |
| `idempotencyKey` | generated | See [Retrying without paying twice](#retrying-without-paying-twice). |

A term costs one credit at depth 1 or 2 and four at depth 3. Terms the API already has stored results for are free,
unless you pass `fresh: true`.

## Start now, collect later

`startSearch()` returns as soon as the search exists. Collect the results from a webhook, or wait for them yourself:

<!-- snippet: start_and_wait -->
```ts
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const pending = await client.startSearch('When to plant out broad beans?');
console.log(`Started ${pending.id}, complete: ${pending.isComplete}`);

const search = await client.waitForSearch(pending.id, { waitTimeout: 120_000 });
console.log(`${search.id}: ${search.status}`);
```

## Webhooks

`verifyWebhook()` verifies the signature and the timestamp, then returns the event with its search. In Express:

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

- The signing key is `ALSOASKED_WEBHOOK_SIGNING_KEY`, read here from `process.env`.
- Pass the raw body, verify inside the request handler, answer with a 2xx within 30 seconds, and do the work in a
  queued job.
- Events can arrive when a search is created, when it starts and when it finishes, and one can be delivered more than
  once. Deduplicate on `event.eventId`, and let the job check `isComplete` on the search it fetches.
- One signing key signs live and sandbox events, so the handler ignores the events of the other environment.
- An event carries the whole search, so a large search is a large request: about 250 MB for 1,000 terms at depth 3.
  `express.raw()` refuses a body over its `limit` (`100kb` by default) before your code runs. Raise it, as the handler
  does, or pass `notifyWebhooks: false` for large searches and collect them with `getSearch()`.
- In Express, register the route before a global `app.use(express.json())`, so the route gets the raw bytes and the
  JSON parser's own limit doesn't reject the request.

Complete handlers for [Express](https://github.com/AlsoAsked/also-asked-typescript/tree/main/examples/webhooks/express),
[Fastify](https://github.com/AlsoAsked/also-asked-typescript/tree/main/examples/webhooks/fastify),
[Hono](https://github.com/AlsoAsked/also-asked-typescript/tree/main/examples/webhooks/hono),
[Next.js](https://github.com/AlsoAsked/also-asked-typescript/blob/main/examples/nextjs/app/api/webhooks/alsoasked/route.ts)
and [Cloudflare Workers](https://github.com/AlsoAsked/also-asked-typescript/blob/main/examples/workers/src/webhook.ts)
are in the examples. Where the framework gives you a web `Request`, pass it whole: `verifyWebhook(request, signingKey)`.

## Errors

Everything the SDK throws extends `AlsoAskedError`. Check for the cases you handle differently, then the base class:

<!-- snippet: catch_errors -->
```ts
import {
  AlsoAskedClient,
  AlsoAskedError,
  InsufficientCreditsError,
  RateLimitError,
  ValidationError,
} from 'alsoasked';

const client = AlsoAskedClient.fromEnv();

try {
  const search = await client.performSearch('how to make cold brew');
  console.log(`Search ${search.id} is complete`);
} catch (error) {
  if (error instanceof InsufficientCreditsError) {
    console.log('Out of credits');
  } else if (error instanceof RateLimitError) {
    console.log(`Rate limited; retry after ${(error.retryAfter ?? 0) / 1000} seconds`);
  } else if (error instanceof ValidationError) {
    for (const fieldError of error.fieldErrors) {
      console.log(`${fieldError.field}: ${fieldError.message}`);
    }
  } else if (error instanceof AlsoAskedError) {
    console.log(`${error.message} (request ID ${error.requestId ?? 'none'})`);
  } else {
    throw error;
  }
}
```

| Error | When |
|---|---|
| `APIError` | The API answered with an error; `statusCode` has the HTTP status. Its subclasses include `AuthenticationError`, `InsufficientPlanError`, `InsufficientCreditsError`, `ValidationError`, `NotFoundError`, `RateLimitError` and `ServerError`. |
| `APIConnectionError`, `APITimeoutError` | No response arrived. |
| `SearchOutcomeUnknownError` | A search was sent but no answer came back, so it may exist. See the next section. |
| `SearchWaitTimeoutError` | The search is still running. Carry on with `waitForSearch(error.searchId)`. |
| Any error with `searchId` from `performSearch` | A poll failed after the search was created. `retryable` is `false` and the message says so: carry on with `waitForSearch(error.searchId)` and don't perform it again. |
| `ConfigurationError`, `InvalidArgumentError` | The key, an option or an argument is wrong; nothing was sent. |

The SDK already retries connection failures, 5xx responses and short rate-limit waits, twice by default. The rate limit
is 200 requests per rolling 5 minutes, per API key and per IP address. Every error has `retryable` and, for support,
`requestId`. `retryable` says whether sending the same call again is safe, so it is always `false` on an error of
`performSearch` once the search exists.

## Retrying without paying twice

A search costs credits, so never send one twice by accident. Create an idempotency key, keep it with the work (the
queue job, the database row), and pass it every time that work runs:

<!-- snippet: idempotency_key -->
```ts
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const terms = ['When to plant out broad beans?'];

// Once, when you create the job. Store it with the job.
const key = client.newIdempotencyKey();

// Each time the job runs. A repeat returns the search the key created and doesn't charge again.
const search = await client.performSearch(terms, { idempotencyKey: key });
console.log(`Search ${search.id}: ${search.status}`);
```

A key works for 24 hours, and the terms (in the same order) and the options must be the same each time. If you didn't
pass a key and get a `SearchOutcomeUnknownError`, the error has the key the SDK generated: send the same search again
with `error.idempotencyKey` rather than starting a new one.

The examples have a
[safe resend](https://github.com/AlsoAsked/also-asked-typescript/blob/main/examples/core/safe-resend.ts), a
[retry loop](https://github.com/AlsoAsked/also-asked-typescript/blob/main/examples/core/retry-loop.ts) and a
[BullMQ job](https://github.com/AlsoAsked/also-asked-typescript/blob/main/examples/jobs/bullmq/job.ts).

## Configuration

`fromEnv()` takes these as an options object, and so does `new AlsoAskedClient(apiKey, options)`. Durations are in
milliseconds.

<!-- snippet: configuration -->
```ts
import { AlsoAskedClient, Environment } from 'alsoasked';

// `maxRetries: 0` turns the automatic retries off, for example in a test; the default is 2.
const client = AlsoAskedClient.fromEnv({ environment: Environment.SANDBOX, maxRetries: 0 });
const account = await client.getAccount();
console.log(`Credits: ${account.credits}`);
```

| Option | Default | What it does |
|---|---|---|
| `environment` | from the key | Insist on `Environment.SANDBOX` or `Environment.LIVE`; a key for the other one throws. Use it in tests. |
| `requestTimeout` | 30,000, or 130,000 for `performSearch()` | How long to wait for each response. |
| `maxRetries` | 2 | Automatic retries. 0 turns them off. |
| `maxRetryWait` | 60,000 | The longest rate-limit wait the SDK sleeps through before it throws instead. |
| `httpClient` | the global `fetch` | Your own `fetch`. Pass on the options it is called with: they turn redirects off, and a redirect would send your API key to another host. |
| `baseUrl` | from the key | Another server, such as a mock. `fromEnv()` also reads `ALSOASKED_BASE_URL`. |
| `userAgentSuffix` | none | Text added to the `User-Agent` header. |

Every method that calls the API also takes `signal`, an `AbortSignal` that bounds the whole call, retries included:
`AbortSignal.timeout(60_000)`, for example. A call it ends rejects with the signal's reason, not an SDK error.
`performSearch()` and `waitForSearch()` take `waitTimeout`, 20 minutes by default.

**Network, proxies and certificate authorities.** Proxy and CA behaviour comes from the runtime's `fetch`, and
passing `httpClient` is the supported way to change either. Node.js's built-in `fetch` doesn't read `HTTPS_PROXY`
unless `NODE_USE_ENV_PROXY=1` is set (Node.js 22.21 or later), or you inject a `fetch` that uses a `ProxyAgent` from
`undici`. Bun and Deno read `HTTPS_PROXY` themselves. On Node.js the SDK trusts the certificate authorities bundled
with Node.js and those in the file named by `NODE_EXTRA_CA_CERTS`. The conformance wire case records whether the
runtime used `HTTPS_PROXY`; a proxy is not a requirement.

## Testing

Use a sandbox key and `environment: Environment.SANDBOX`, so a test can never spend live credits. To test without the
network, pass a mock `fetch` as `httpClient`. To test your webhook handler, `signWebhookForTesting()` from
`alsoasked/testing` signs a sample body the way AlsoAsked does:

<!-- snippet: sign_webhook -->
```ts
import { verifyWebhook } from 'alsoasked';
import { sampleWebhookBody, signWebhookForTesting } from 'alsoasked/testing';

const body = sampleWebhookBody();
const headers = await signWebhookForTesting(body, 'a-test-signing-key');

const event = await verifyWebhook(body, headers, 'a-test-signing-key');
console.log(`Event ${event.eventId} for search ${event.search.id}`);
```

[`examples/core/testing.ts`](https://github.com/AlsoAsked/also-asked-typescript/blob/main/examples/core/testing.ts)
shows both.

## More

- [API documentation](https://developers.alsoasked.com): the endpoints, webhooks, rate limits and credits in full
- [Examples](https://github.com/AlsoAsked/also-asked-typescript/tree/main/examples): every call, plus Express, Fastify,
  Hono, Next.js, Cloudflare Workers, queue jobs and bulk searches
- [CHANGELOG.md](CHANGELOG.md)
- Bugs and feature requests: [open an issue](https://github.com/AlsoAsked/also-asked-typescript/issues). Help with your
  account: [alsoasked.com/contact](https://alsoasked.com/contact)
- [SECURITY.md](SECURITY.md): reporting a security problem, the supported versions and verifying a release

This package follows semantic versioning and targets API v1.1. Only the latest major version gets fixes. MIT licence.
