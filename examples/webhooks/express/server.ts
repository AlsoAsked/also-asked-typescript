// The README webhook handler (plan sections 2.11 and 2.17): Express with the raw body.
// snippet:start webhook_express helper.verifyWebhook prop.environment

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
// snippet:end
