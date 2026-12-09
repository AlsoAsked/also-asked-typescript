// A webhook handler for the Next.js App Router: `app/api/webhooks/alsoasked/route.ts`.
// snippet:start webhook_nextjs helper.verifyWebhook.request
import process from 'node:process';
import {
  AlsoAskedClient,
  verifyWebhook,
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const queue: string[] = []; // Stands in for your job queue.

// A route handler has no body parser. With a proxy (middleware) configured, Next.js buffers bodies only up to
// `experimental.proxyClientMaxBodySize`, 10 MB by default, and cuts the rest, which fails the signature.
export async function POST(request: Request): Promise<Response> {
  try {
    const event = await verifyWebhook(request, process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '');
    if (event.environment === client.environment) {
      queue.push(event.search.id); // Queue the search ID, never the raw request.
      console.log(`Queued search ${event.search.id}`);
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      return new Response(null, { status: 401 });
    }
    if (error instanceof WebhookBodyTooLargeError) {
      return new Response(null, { status: 413 });
    }
    if (error instanceof WebhookMalformedBodyError) {
      console.warn(`Unusable webhook body: ${error.message}`);
      return new Response(null, { status: 204 });
    }
    throw error;
  }
}
// snippet:end
