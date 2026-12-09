// A Next.js route handler: `startSearch` and a webhook, with no retry wait and a time limit on each call.
// snippet:start serverless_nextjs op.startSearch
import { AlsoAskedClient, RateLimitError } from 'alsoasked';

export async function POST(request: Request): Promise<Response> {
  const { terms } = (await request.json()) as { terms: string[] };
  // `maxRetryWait: 0` stops 429 sleeps; the signal bounds the rest. The result arrives by webhook.
  const client = AlsoAskedClient.fromEnv({ maxRetryWait: 0 });
  try {
    const search = await client.startSearch(terms, {
      notifyWebhooks: true,
      signal: AbortSignal.timeout(10_000),
    });
    return new Response(search.id, { status: 202 });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response(String((error.retryAfter ?? 0) / 1000), { status: 429 });
    }
    throw error;
  }
}
// snippet:end
