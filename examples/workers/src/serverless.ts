// A Cloudflare Worker: `startSearch` and a webhook, with no retry wait and a time limit on each call.
// snippet:start serverless_workers op.startSearch
import {
  AlsoAskedClient,
  InvalidArgumentError,
  RateLimitError,
  SearchOutcomeUnknownError,
} from 'alsoasked';

interface Env {
  readonly ALSOASKED_API_KEY: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { terms } = (await request.json()) as { terms: string[] };
    // `maxRetryWait: 0` stops 429 sleeps; the signal bounds the rest. The result arrives by webhook.
    const client = new AlsoAskedClient(env.ALSOASKED_API_KEY, { maxRetryWait: 0 });
    // A caller that sends the request again sends the same key, so a retry can't start a second search.
    const idempotencyKey = request.headers.get('Idempotency-Key') ?? client.newIdempotencyKey();
    const headers = { 'Idempotency-Key': idempotencyKey };
    const signal = AbortSignal.timeout(10_000);
    try {
      const search = await client.startSearch(terms, {
        notifyWebhooks: true,
        idempotencyKey,
        signal,
      });
      return new Response(search.id, { status: 202, headers });
    } catch (error) {
      if (error instanceof InvalidArgumentError) {
        return new Response(error.message, { status: 400 });
      }
      if (error instanceof RateLimitError) {
        return new Response(String((error.retryAfter ?? 0) / 1000), { status: 429 });
      }
      if (error instanceof SearchOutcomeUnknownError || signal.aborted) {
        // The search may exist: the caller sends the same request again with this key.
        return new Response('Send the request again.', { status: 503, headers });
      }
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
// snippet:end
