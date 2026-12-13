// About 1,000 terms in batches: start each batch, then wait for it, and stop at a rate limit longer than the SDK waits out.
// snippet:start bulk_search op.startSearch helper.waitForSearch
import {
  AlsoAskedClient,
  RateLimitError,
  type Search,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
} from 'alsoasked';

const client = AlsoAskedClient.fromEnv();

/** Starts one batch; after an unknown outcome, sends it once more with the same key, so it can't start twice. */
async function startBatch(batch: string[]): Promise<Search> {
  try {
    // `notifyWebhooks: false` keeps webhook bodies of this size off your endpoint; poll instead.
    return await client.startSearch(batch, { notifyWebhooks: false });
  } catch (error) {
    if (error instanceof SearchOutcomeUnknownError) {
      return await client.startSearch(batch, {
        notifyWebhooks: false,
        idempotencyKey: error.idempotencyKey,
      });
    }
    throw error;
  }
}

const terms = Array.from({ length: 1000 }, (_, number) => `how to grow broad beans ${number}`);
const batchSize = 100;
const stillRunning: string[] = [];

for (let start = 0; start < terms.length; start += batchSize) {
  const number = start / batchSize;
  let started: Search;
  try {
    started = await startBatch(terms.slice(start, start + batchSize));
  } catch (error) {
    if (error instanceof RateLimitError) {
      const seconds = (error.retryAfter ?? 0) / 1000;
      console.log(`Rate limited at batch ${number}; start again from it after ${seconds} seconds`);
      break;
    }
    throw error;
  }
  try {
    const search = await client.waitForSearch(started.id);
    console.log(`Batch ${number}: ${search.id} ${search.status}`);
    if (search.meta?.rateLimit !== undefined) {
      console.log(`  ${search.meta.rateLimit.remaining} requests left`);
    }
  } catch (error) {
    if (error instanceof SearchWaitTimeoutError) {
      // The batch is still running: keep its ID, and get it later with getSearch().
      stillRunning.push(started.id);
      continue;
    }
    throw error;
  }
}
if (stillRunning.length > 0) {
  console.log(`Still running: ${stillRunning.join(', ')}`);
}
// snippet:end
