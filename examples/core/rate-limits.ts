// Let the client wait out a short 429, then read the budget from the response headers.
// snippet:start rate_limits op.getAccount
import { AlsoAskedClient, RateLimitError } from 'alsoasked';

// `maxRetryWait` is the longest 429 `Retry-After` the client sleeps for; 0 turns the wait off.
const client = AlsoAskedClient.fromEnv({ maxRetryWait: 60_000 });

try {
  const account = await client.getAccount();
  const { rateLimit } = account.meta;
  if (rateLimit !== undefined) {
    console.log(`${rateLimit.remaining} of ${rateLimit.limit} requests left`);
  }
  console.log(`Credits: ${account.credits}`);
} catch (error) {
  if (error instanceof RateLimitError) {
    console.log(`Rate limited; retry after ${(error.retryAfter ?? 0) / 1000} seconds`);
  }
  throw error;
}
// snippet:end
