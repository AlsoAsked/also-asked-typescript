// Walk the whole history, and resume from the error's page after a rate limit.
// snippet:start iterate_searches helper.iterateSearches
import { setTimeout as sleep } from 'node:timers/promises';
import { AlsoAskedClient, RateLimitError } from 'alsoasked';

// Production: leave `maxRetryWait` at its default; 0 throws at the first rate limit to show
// the resume below.
const client = AlsoAskedClient.fromEnv({ maxRetryWait: 0 });
const seen = new Set<string>();
let page = 1;
let finished = false;

while (!finished) {
  try {
    for await (const summary of client.iterateSearches({ page, count: 2 })) {
      if (!seen.has(summary.id)) {
        seen.add(summary.id);
        console.log(`${summary.id}: ${summary.isDeleted ? 'deleted' : summary.status}`);
      }
    }
    finished = true;
  } catch (error) {
    if (!(error instanceof RateLimitError) || error.page === undefined) {
      throw error;
    }
    console.log(`Rate limited; retry after ${(error.retryAfter ?? 1000) / 1000} seconds`);
    await sleep(error.retryAfter ?? 1000);
    ({ page } = error);
  }
}
// snippet:end
