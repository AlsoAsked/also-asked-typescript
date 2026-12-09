// Perform a search with every search input set.
// snippet:start perform_search op.performSearch
import { AlsoAskedClient, Language, Region } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const search = await client.performSearch(
  ['When to plant out broad beans?', 'How to grow broad beans?', 'When to harvest broad beans?'],
  {
    language: Language.EN,
    region: Region.GB,
    depth: 3,
    fresh: false,
    notifyWebhooks: true,
    coordinates: { latitude: 51.5072, longitude: -0.1276 },
    idempotencyKey: client.newIdempotencyKey(),
  },
);

for (const query of search.queries) {
  console.log(`${query.term}: ${query.status}`);
  if (query.isSuccess) {
    for (const result of query.resultsDepthFirst()) {
      console.log(`  ${result.question}`);
    }
  }
}
// snippet:end
