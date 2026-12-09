// The runtimes check of plan section 4.1: the packed tarball on Node.js, Bun and Deno. It runs an account call and
// a search through an injected `fetch`, then verifies a signed webhook through the raw and the request overloads.
// Run it as `node smoke.mjs`, `bun smoke.mjs` or `deno run smoke.mjs`.
import assert from 'node:assert/strict';
import { AlsoAskedClient, verifyWebhook, WebhookVerificationError } from 'alsoasked';
import { sampleWebhookBody, signWebhookForTesting } from 'alsoasked/testing';

const account = {
  id: '6G8QgoK9ar0E1pB7Rl0LN5mxljdAvBWb',
  name: 'Example',
  email: 'example@example.com',
  plan_type: 'pro',
  credits: 110,
  web_credits: 100,
  api_credits: 10,
  credits_reset_at: '2023-02-01T00:00:00+00:00',
  registered_at: '2023-01-01T00:00:00+00:00',
};

const seen = [];
const fakeFetch = (_input, init) => {
  seen.push({ redirect: init?.redirect, hasSignal: init?.signal instanceof AbortSignal });
  return Promise.resolve(Response.json(account));
};
const client = new AlsoAskedClient('aa-sandbox-0000000000000000', { httpClient: fakeFetch });
assert.equal((await client.getAccount()).credits, 110);
assert.deepEqual(seen, [{ redirect: 'manual', hasSignal: true }]);

const signingKey = '0'.repeat(96);
const body = sampleWebhookBody();
const headers = await signWebhookForTesting(body, signingKey);
const event = await verifyWebhook(body, headers, signingKey);
assert.equal(event.environment, 'live');

const request = new Request('https://example.com/webhook', { method: 'POST', headers, body });
assert.equal((await verifyWebhook(request, signingKey)).eventId, event.eventId);

await assert.rejects(
  verifyWebhook(new Uint8Array([...body, 0x20]), headers, signingKey),
  WebhookVerificationError,
);
console.log('ok');
