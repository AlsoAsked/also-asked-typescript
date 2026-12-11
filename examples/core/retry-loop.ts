// Your own retry loop, with the key created once outside it.
// snippet:start retry_loop op.performSearch
import { setTimeout as sleep } from 'node:timers/promises';
import { AlsoAskedClient, APIError, SearchOutcomeUnknownError } from 'alsoasked';

const terms = ['When to plant out broad beans?'];
// The loop below does the retrying, so the client's own retries are off.
const client = AlsoAskedClient.fromEnv({ maxRetries: 0 });
const idempotencyKey = client.newIdempotencyKey();

let search;
for (let attempt = 0; search === undefined; attempt += 1) {
  try {
    search = await client.performSearch(terms, { idempotencyKey });
  } catch (error) {
    const unknown = error instanceof SearchOutcomeUnknownError;
    if (attempt === 2 || !(unknown || (error instanceof APIError && error.retryable))) {
      throw error;
    }
    console.log(
      unknown
        ? `Attempt ${attempt + 1} had an unknown outcome; resending with the same key`
        : `Attempt ${attempt + 1} failed; retrying`,
    );
    await sleep(2 ** attempt * 10); // Production: seconds, not milliseconds.
  }
}
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
