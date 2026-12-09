// List one page of the search history, and read the rate limit from its response.
// snippet:start list_searches op.listSearches helper.SearchSummary.isDeleted
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const page = await client.listSearches({ page: 1, count: 4 });

for (const summary of page.results) {
  if (summary.isDeleted) {
    console.log(`${summary.id}: deleted`);
  } else {
    console.log(`${summary.id}: ${summary.status} ${summary.terms.join(', ')}`);
  }
}
console.log(`Page ${page.page} of ${page.total} searches`);
if (page.meta.rateLimit !== undefined) {
  console.log(`Rate limit remaining: ${page.meta.rateLimit.remaining}`);
}
// snippet:end
