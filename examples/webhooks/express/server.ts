// The README webhook handler (CONTRACT.md: Webhooks): Express with the raw body.
//
// Before you deploy:
// 1. Set `limit` above your largest search. A webhook event carries the whole search (about 250 MB for 1,000 terms at
//    depth 3), and `express.raw()` answers a body over its limit, 100kb by default, with a 413 before the handler runs.
// 2. Register this route before a global `app.use(express.json())`. A JSON parser that runs first leaves no raw bytes
//    to verify and applies its own limit; registered first, the route answers and the global parser never sees it.
// 3. Record the ID of each search you start (`ourSearches` here), so the handler can accept a version 1 body for it.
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
