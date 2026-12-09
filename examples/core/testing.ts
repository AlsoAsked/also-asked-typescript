// Test your own code with an injected `fetch` and a signed webhook.
// snippet:start testing helper.verifyWebhook helper.signWebhookForTesting helper.sampleWebhookBody
import { AlsoAskedClient, AlsoAskedError, verifyWebhook } from 'alsoasked';
import { sampleWebhookBody, signWebhookForTesting } from 'alsoasked/testing';

const signingKey = '0'.repeat(96);

// A fetch that answers the account call without a network.
const fakeFetch: typeof fetch = () =>
  Promise.resolve(
    Response.json({
      id: '6G8QgoK9ar0E1pB7Rl0LN5mxljdAvBWb',
      name: 'Example',
      email: 'example@example.com',
      plan_type: 'pro',
      credits: 110,
      web_credits: 100,
      api_credits: 10,
      credits_reset_at: '2023-02-01T00:00:00+00:00',
      registered_at: '2023-01-01T00:00:00+00:00',
    }),
  );
const client = new AlsoAskedClient('aa-sandbox-0000000000000000', { httpClient: fakeFetch });
console.log(`Credits: ${(await client.getAccount()).credits}`);

const body = sampleWebhookBody();
const tampered = new Uint8Array([...body, 0x20]);
const now = Date.now();
const deliveries = [
  { label: 'valid', sent: body, at: now },
  { label: 'tampered', sent: tampered, at: now },
  { label: 'stale', sent: body, at: now - 301_000 },
];
for (const { label, sent, at } of deliveries) {
  const headers = await signWebhookForTesting(body, signingKey, new Date(at));
  try {
    const event = await verifyWebhook(sent, headers, signingKey);
    // A handler set up for the sandbox ignores this live event: compare `event.environment`.
    console.log(`${label}: ${event.eventId} from ${event.environment}`);
  } catch (error) {
    if (!(error instanceof AlsoAskedError)) {
      throw error;
    }
    console.log(`${label}: ${error.name}`);
  }
}
// snippet:end
