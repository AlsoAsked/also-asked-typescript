// About 1,000 terms in batches: start each batch, then wait for it, and stop at a rate limit longer than the SDK waits out.
// snippet:start bulk_search op.startSearch helper.waitForSearch
import { AlsoAskedClient, RateLimitError } from 'alsoasked';

const terms = Array.from({ length: 1000 }, (_, number) => `how to grow broad beans ${number}`);
const batchSize = 100;
const client = AlsoAskedClient.fromEnv();

for (let start = 0; start < terms.length; start += batchSize) {
  const batch = terms.slice(start, start + batchSize);
  const number = start / batchSize;
  try {
    // `notifyWebhooks: false` keeps webhook bodies of this size off your endpoint; poll instead.
    const started = await client.startSearch(batch, { notifyWebhooks: false });
    const search = await client.waitForSearch(started.id, { waitTimeout: 300_000 });
    console.log(`Batch ${number}: ${search.id} ${search.status}`);
    if (search.meta?.rateLimit !== undefined) {
      console.log(`  ${search.meta.rateLimit.remaining} requests left`);
    }
  } catch (error) {
    if (error instanceof RateLimitError) {
      console.log(`Rate limited at batch ${number}; retry after ${(error.retryAfter ?? 0) / 1000}`);
      break;
    }
    throw error;
  }
}
// snippet:end
