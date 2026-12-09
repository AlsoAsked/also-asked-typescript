// Create the idempotency key before the call and keep it for safe retries.
// snippet:start idempotency_key helper.newIdempotencyKey
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const key = client.newIdempotencyKey();
console.log('Stored the key with the job');

const search = await client.performSearch('When to plant out broad beans?', {
  idempotencyKey: key,
});
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
