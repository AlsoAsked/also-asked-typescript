// The README's search options: a search with a language, a region and a depth.
// snippet:start search_options op.performSearch
import { AlsoAskedClient, Language, Region } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const search = await client.performSearch(
  ['When to plant out broad beans?', 'How to grow broad beans?'],
  { language: Language.EN, region: Region.GB, depth: 3 },
);
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
