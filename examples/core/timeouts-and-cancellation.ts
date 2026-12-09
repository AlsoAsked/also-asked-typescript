// Bound a call with `requestTimeout` and an `AbortSignal`, and resend with the key made before the call.
// snippet:start timeouts_and_cancellation op.performSearch
import { AlsoAskedClient, APITimeoutError, SearchOutcomeUnknownError } from 'alsoasked';

const terms = ['When to plant out broad beans?'];
const client = AlsoAskedClient.fromEnv();
// Created before the call, so it survives a timeout or a cancel.
const idempotencyKey = client.newIdempotencyKey();

// Production: leave `requestTimeout` at its default; 1 ms exercises the timeout path here.
const impatient = AlsoAskedClient.fromEnv({ requestTimeout: 1, maxRetries: 0 });
try {
  await impatient.getAccount();
} catch (error) {
  if (error instanceof APITimeoutError) {
    console.log(`Timed out after ${error.attempts} attempt`);
  }
}
try {
  await impatient.performSearch(terms, { idempotencyKey });
} catch (error) {
  if (error instanceof SearchOutcomeUnknownError) {
    console.log(
      `Outcome unknown; the error carries the key: ${error.idempotencyKey === idempotencyKey}`,
    );
  }
}

// A signal cancels a call; it doesn't stop or refund a search, and the key still identifies it.
const search = await client.performSearch(terms, {
  idempotencyKey,
  signal: AbortSignal.timeout(120_000),
});
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
