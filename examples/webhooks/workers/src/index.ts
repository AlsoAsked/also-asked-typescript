// A webhook handler for Cloudflare Workers: the request overload reads the body under the SDK's cap.
// snippet:start webhook_workers helper.verifyWebhook.request
import {
  verifyWebhook,
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from 'alsoasked';

interface Env {
  readonly ALSOASKED_WEBHOOK_SIGNING_KEY: string;
  readonly ALSOASKED_ENVIRONMENT: string;
  readonly SEARCHES: Queue<string>;
}

// A Worker takes a request body of up to 100 MB on the Free and Pro plans, with 128 MB of memory, so a large
// search doesn't fit: use `notifyWebhooks: false` and poll for those.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const event = await verifyWebhook(request, env.ALSOASKED_WEBHOOK_SIGNING_KEY);
      if (event.environment === env.ALSOASKED_ENVIRONMENT) {
        await env.SEARCHES.send(event.search.id); // Queue the search ID, never the raw request.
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
  },
} satisfies ExportedHandler<Env>;
// snippet:end
