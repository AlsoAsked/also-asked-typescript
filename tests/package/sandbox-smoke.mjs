// The sandbox smoke suite, as plain JavaScript so the release verify job runs it from the packed
// tarball on the floor Node. It reads the rate-limit and credit thresholds first: on a push below a threshold it
// skips, and with --release it fails. It asserts exact request counts for `[server_error]`, `[unexpected_error]` and
// `[rate_limit]`, and runs the replay, 402, `[error]`, `[no_results]`, `[delay N]` and `[timeout]` cases. It never
// prints response bodies and never touches production.
//
// Usage: node tests/package/sandbox-smoke.mjs [--release]   (ALSOASKED_API_KEY holds a sandbox key)
import assert from 'node:assert/strict';
import process from 'node:process';
import {
  AlsoAskedClient,
  Environment,
  InsufficientCreditsError,
  RateLimitError,
  SearchOutcomeUnknownError,
  ServerError,
} from 'alsoasked';

const MIN_CREDITS = 40;
const MIN_RATE_REMAINING = 40;
const EXPECTED_ATTEMPTS = 3;
const TERMS = ['alsoasked sandbox smoke', 'when to plant broad beans'];
const release = process.argv.includes('--release');

const key = process.env.ALSOASKED_API_KEY ?? process.env.ALSOASKED_SANDBOX_KEY;
if (!key) {
  if (release) {
    console.error('ALSOASKED_API_KEY is required in a release verify job');
    process.exit(1);
  }
  console.log('no sandbox key; skipping the smoke suite');
  process.exit(0);
}

let requests = 0;
const countingFetch = (input, init) => {
  requests += 1;
  return fetch(input, init);
};
const makeClient = (options = {}) =>
  new AlsoAskedClient(key, {
    environment: Environment.SANDBOX,
    maxRetries: 2,
    maxRetryWait: 60_000,
    httpClient: countingFetch,
    ...options,
  });

async function expectRejection(promise, errorClass) {
  try {
    await promise;
  } catch (error) {
    assert.ok(
      error instanceof errorClass,
      `expected ${errorClass.name}, got ${error?.constructor?.name}`,
    );
    return error;
  }
  throw new assert.AssertionError({ message: `expected ${errorClass.name}` });
}

const client = makeClient();
const account = await client.getAccount();
const remaining = account.meta?.rateLimit?.remaining ?? MIN_RATE_REMAINING;
console.log(`sandbox account reachable; credits=${account.credits} rate_remaining=${remaining}`);
if (account.credits < MIN_CREDITS || remaining < MIN_RATE_REMAINING) {
  const message = `sandbox thresholds too low: credits=${account.credits} (need ${MIN_CREDITS}), rate remaining=${remaining} (need ${MIN_RATE_REMAINING})`;
  if (release) {
    console.error(message);
    process.exit(1);
  }
  console.log(`skipping: ${message}`);
  process.exit(0);
}

// The sandbox finishes [timeout] 120 s after the POST, so it starts first and is waited for last, with headroom for
// scheduling; the other checks run inside those 120 s.
const slow = await client.startSearch('[timeout]');

requests = 0;
let idempotencyKey = client.newIdempotencyKey();
let error = await expectRejection(
  client.startSearch('[server_error]', { idempotencyKey }),
  ServerError,
);
assert.equal(error.idempotencyKey, idempotencyKey, 'server_error carries the key');
assert.equal(requests, EXPECTED_ATTEMPTS, `[server_error] sent ${requests} requests, expected 3`);

requests = 0;
idempotencyKey = client.newIdempotencyKey();
error = await expectRejection(
  client.startSearch('[unexpected_error]', { idempotencyKey }),
  SearchOutcomeUnknownError,
);
assert.equal(error.idempotencyKey, idempotencyKey, 'outcome-unknown carries the key');
assert.equal(
  requests,
  EXPECTED_ATTEMPTS,
  `[unexpected_error] sent ${requests} requests, expected 3`,
);

requests = 0;
await expectRejection(client.startSearch('[rate_limit]'), RateLimitError);
assert.equal(requests, EXPECTED_ATTEMPTS, `[rate_limit] sent ${requests} requests, expected 3`);

for (const overrides of [{ maxRetries: 0 }, { maxRetryWait: 0 }]) {
  requests = 0;
  const single = makeClient(overrides);
  await expectRejection(single.startSearch('[rate_limit]'), RateLimitError);
  single.close();
  assert.equal(requests, 1, `[rate_limit] ${JSON.stringify(overrides)} sent ${requests} requests`);
}

idempotencyKey = client.newIdempotencyKey();
const started = await client.startSearch(TERMS, { idempotencyKey });
const replayed = await client.performSearch(TERMS, { idempotencyKey });
assert.equal(replayed.id, started.id, 'replay returns the same search');
assert.equal(replayed.meta?.replayed, true, 'replay is marked replayed');

requests = 0;
const manyTerms = Array.from({ length: 251 }, (_, index) => `smoke term ${index}`);
await expectRejection(client.startSearch(manyTerms, { depth: 3 }), InsufficientCreditsError);
assert.equal(requests, 1, `402 case sent ${requests} requests, expected 1`);

for (const term of ['[error]', '[no_results]', '[delay 1]']) {
  await client.startSearch(term);
}

let seen = 0;
for await (const _summary of client.iterateSearches({ count: 100 })) {
  seen += 1;
  if (seen >= 2) {
    break;
  }
}

const waited = await client.waitForSearch(slow.id, { waitTimeout: 150_000 });
assert.equal(waited.isComplete, true, '[timeout] eventually completes');
client.close();
console.log('sandbox smoke suite passed');
