// Start a search without waiting, then wait for it with a bound.
// snippet:start start_and_wait op.startSearch helper.waitForSearch helper.Search.isComplete
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const pending = await client.startSearch('When to plant out broad beans?');
console.log(`Started ${pending.id}, complete: ${pending.isComplete}`);

const search = await client.waitForSearch(pending.id, { waitTimeout: 120_000 });
console.log(`${search.id}: ${search.status}`);
// snippet:end
