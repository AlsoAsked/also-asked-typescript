// A BullMQ job that keeps the idempotency key with the job, so a redelivery can't charge twice.
// snippet:start queue_job op.performSearch helper.newIdempotencyKey
import { fileURLToPath } from 'node:url';
import { AlsoAskedClient } from 'alsoasked';
import { type Queue, Worker } from 'bullmq';

interface SearchJob {
  readonly terms: readonly string[];
  readonly idempotencyKey: string;
}

/** Runs a stored search; a redelivered job passes the same key, so the search is replayed, not repeated. */
async function runSearch(job: SearchJob): Promise<string> {
  const client = AlsoAskedClient.fromEnv({ maxRetries: 0 });
  const search = await client.performSearch(job.terms, { idempotencyKey: job.idempotencyKey });
  return `${search.id}: ${search.status}`;
}

/** Creates the key before queueing and stores it with the job; `jobId` also de-duplicates the add. */
async function enqueue(queue: Queue<SearchJob>, terms: readonly string[]): Promise<void> {
  const idempotencyKey = AlsoAskedClient.fromEnv().newIdempotencyKey();
  await queue.add('search', { terms, idempotencyKey }, { jobId: idempotencyKey });
}

// In your worker process:
//   const connection = { host: 'localhost', port: 6379 };
//   new Worker<SearchJob>('searches', (job) => runSearch(job.data), { connection });
//   await enqueue(new Queue<SearchJob>('searches', { connection }), ['When to plant out broad beans?']);
export { enqueue, runSearch, Worker };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The example scenario answers this one direct call.
  const idempotencyKey = AlsoAskedClient.fromEnv().newIdempotencyKey();
  console.log(await runSearch({ terms: ['When to plant out broad beans?'], idempotencyKey }));
}
// snippet:end
