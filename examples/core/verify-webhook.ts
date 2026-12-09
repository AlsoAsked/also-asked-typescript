// Verify a webhook event from raw bytes and headers, as a handler would.
// snippet:start verify_webhook helper.verifyWebhook
import process from 'node:process';
import { verifyWebhook, WebhookMalformedBodyError, WebhookVerificationError } from 'alsoasked';
import { sampleWebhookBody, signWebhookForTesting } from 'alsoasked/testing';

const signingKey = process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '';

/** Returns the HTTP status to answer a delivery with. */
async function handle(
  rawBody: Uint8Array,
  headers: Record<string, string>,
  appEnvironment: string,
): Promise<number> {
  try {
    const event = await verifyWebhook(rawBody, headers, signingKey);
    if (event.environment !== appEnvironment) {
      console.log(`Ignored an event from ${event.environment ?? 'an unknown environment'}`);
      return 200;
    }
    console.log(`Event ${event.eventId} for search ${event.search.id}`);
    return 200;
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      console.log(`Rejected: ${error.reason}`);
      return 401;
    }
    if (error instanceof WebhookMalformedBodyError) {
      console.log('Malformed body; log it and answer 2xx so it is not redelivered');
      return 200;
    }
    throw error;
  }
}

const body = sampleWebhookBody();
const signed = await signWebhookForTesting(body, signingKey);

// A delivery without the signature headers is rejected.
await handle(body, { 'content-type': 'application/json' }, 'live');
// A signed delivery from another environment is acknowledged and ignored.
await handle(body, signed, 'sandbox');
// A signed delivery from this app's environment is accepted.
await handle(body, signed, 'live');
// snippet:end
