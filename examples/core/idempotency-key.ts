// Create the idempotency key once, keep it with the job, and pass it each time the job runs.
// snippet:start idempotency_key helper.newIdempotencyKey
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const terms = ['When to plant out broad beans?'];

// Once, when you create the job. Store it with the job.
const key = client.newIdempotencyKey();

// Each time the job runs. A repeat returns the search the key created and doesn't charge again.
const search = await client.performSearch(terms, { idempotencyKey: key });
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
