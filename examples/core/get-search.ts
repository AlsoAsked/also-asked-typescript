// Get one search and print every question depth first.
// snippet:start get_search op.getSearch helper.Search.resultsDepthFirst helper.Query.resultsDepthFirst helper.Result.resultsDepthFirst helper.Search.isDeleted
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const search = await client.getSearch('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba');

if (search.isDeleted) {
  console.log('The search was deleted');
}
for (const result of search.resultsDepthFirst()) {
  console.log(result.question);
  // `result.resultsDepthFirst()` yields only that question's descendants.
}
// snippet:end
