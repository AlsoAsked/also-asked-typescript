// Sign a sample webhook body for a test of your handler, then verify it as the handler would.
// snippet:start sign_webhook helper.signWebhookForTesting helper.sampleWebhookBody helper.verifyWebhook
import { verifyWebhook } from 'alsoasked';
import { sampleWebhookBody, signWebhookForTesting } from 'alsoasked/testing';

const body = sampleWebhookBody();
const headers = await signWebhookForTesting(body, 'a-test-signing-key');

const event = await verifyWebhook(body, headers, 'a-test-signing-key');
console.log(`Event ${event.eventId} for search ${event.search.id}`);
// snippet:end
