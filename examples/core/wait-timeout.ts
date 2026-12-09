// A wait bound raises `SearchWaitTimeoutError`; keep waiting with the same search ID.
// snippet:start wait_timeout helper.waitForSearch
import { AlsoAskedClient, SearchWaitTimeoutError } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
let search = await client.startSearch('When to plant out broad beans?');

try {
  // Production: leave `waitTimeout` at its default of 20 minutes; 0 shows the timeout path here.
  search = await client.waitForSearch(search.id, { waitTimeout: 0 });
} catch (error) {
  if (!(error instanceof SearchWaitTimeoutError) || error.searchId === undefined) {
    throw error;
  }
  console.log(`Still running: ${error.searchId}`);
  search = await client.waitForSearch(error.searchId);
}
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
