// A webhook handler for Fastify: a scoped parser keeps the JSON body as raw bytes.
// snippet:start webhook_fastify helper.verifyWebhook
import process from 'node:process';
import {
  AlsoAskedClient,
  verifyWebhook,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';
import Fastify from 'fastify';

const client = AlsoAskedClient.fromEnv();
const signingKey = process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '';
const queue: string[] = []; // Stands in for your job queue.

const app = Fastify();
// Fastify's `bodyLimit` defaults to 1 MiB; depth-3 searches can be far larger. The scoped parser replaces the
// built-in JSON parser inside this plugin only.
await app.register((scope, _options, done) => {
  scope.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer', bodyLimit: 1_073_741_824 },
    (_request, body, parsed) => {
      parsed(null, body);
    },
  );
  scope.post('/webhooks/alsoasked', async (request, reply) => {
    try {
      const event = await verifyWebhook(request.body as Buffer, request.headers, signingKey);
      if (event.environment === client.environment) {
        queue.push(event.search.id); // Queue the search ID, never the raw request.
        console.log(`Queued search ${event.search.id}`);
      }
      return await reply.code(204).send();
    } catch (error) {
      if (error instanceof WebhookVerificationError) {
        return await reply.code(401).send();
      }
      if (error instanceof WebhookMalformedBodyError) {
        request.log.warn(`Unusable webhook body: ${error.message}`);
        return await reply.code(204).send();
      }
      throw error;
    }
  });
  done();
});

await app.listen({ port: Number(process.env['PORT'] ?? 3000) });
// snippet:end
