// A webhook handler for Hono on Node.js: the request overload reads the body under the SDK's cap.
// snippet:start webhook_hono helper.verifyWebhook.request
import process from 'node:process';
import { serve } from '@hono/node-server';
import {
  AlsoAskedClient,
  verifyWebhook,
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';
import { Hono } from 'hono';

const client = AlsoAskedClient.fromEnv();
const signingKey = process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '';
const queue: string[] = []; // Stands in for your job queue.

const app = new Hono();
// Neither Hono nor `@hono/node-server` limits the body; `maxBodyBytes` (1 GiB by default) is the cap.
app.post('/webhooks/alsoasked', async (context) => {
  try {
    const event = await verifyWebhook(context.req.raw, signingKey, { maxBodyBytes: 1_073_741_824 });
    if (event.environment === client.environment) {
      queue.push(event.search.id); // Queue the search ID, never the raw request.
      console.log(`Queued search ${event.search.id}`);
    }
    return context.body(null, 204);
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      return context.body(null, 401);
    }
    if (error instanceof WebhookBodyTooLargeError) {
      return context.body(null, 413);
    }
    if (error instanceof WebhookMalformedBodyError) {
      console.warn(`Unusable webhook body: ${error.message}`);
      return context.body(null, 204);
    }
    throw error;
  }
});

serve({ fetch: app.fetch, port: Number(process.env['PORT'] ?? 3000) });
// snippet:end
