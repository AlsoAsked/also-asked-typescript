// Delete a search from the search history.
// snippet:start delete_search op.deleteSearch
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const meta = await client.deleteSearch('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba');
console.log(`Deleted; request ID ${meta.requestId ?? 'none'}`);
// snippet:end
