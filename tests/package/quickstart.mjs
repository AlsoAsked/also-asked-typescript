// The README quick start as plain JavaScript, so the packaging test can run it on the floor runtime (Node.js
// 22.12 can't strip types). `scripts/run-examples.ts --package` runs it against the quickstart example session
// with `ALSOASKED_BASE_URL` set, and compares its output with the quickstart example's.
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
