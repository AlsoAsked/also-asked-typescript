// The README quick start: perform a search against the sandbox and print every question.
// Run it with ALSOASKED_API_KEY set to a sandbox key.
// snippet:start quickstart ctor.fromEnv op.performSearch helper.Query.isSuccess helper.Query.resultsDepthFirst
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const search = await client.performSearch('how to brew coffee', { language: 'en', region: 'gb' });

for (const query of search.queries) {
  console.log(query.term);
  if (!query.isSuccess) {
    console.log(`  status: ${query.status}`);
  }
  for (const result of query.resultsDepthFirst()) {
    console.log(`  ${result.question}`);
  }
}
console.log(`Credits left: ${search.meta?.credits ?? 'unknown'}`);
// snippet:end
