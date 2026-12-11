// The README's errors: the few branches most code needs, ending with the base class.
// snippet:start catch_errors op.performSearch
import {
  AlsoAskedClient,
  AlsoAskedError,
  InsufficientCreditsError,
  RateLimitError,
  ValidationError,
} from 'alsoasked';

const client = AlsoAskedClient.fromEnv();

try {
  const search = await client.performSearch('how to make cold brew');
  console.log(`Search ${search.id} is complete`);
} catch (error) {
  if (error instanceof InsufficientCreditsError) {
    console.log('Out of credits');
  } else if (error instanceof RateLimitError) {
    console.log(`Rate limited; retry after ${(error.retryAfter ?? 0) / 1000} seconds`);
  } else if (error instanceof ValidationError) {
    for (const fieldError of error.fieldErrors) {
      console.log(`${fieldError.field}: ${fieldError.message}`);
    }
  } else if (error instanceof AlsoAskedError) {
    console.log(`${error.message} (request ID ${error.requestId ?? 'none'})`);
  } else {
    throw error;
  }
}
// snippet:end
