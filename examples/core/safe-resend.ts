// Resend an ambiguous POST with the same key and inputs after `SearchOutcomeUnknownError`.
// snippet:start safe_resend op.performSearch
import { AlsoAskedClient, SearchOutcomeUnknownError } from 'alsoasked';

const terms = ['When to plant out broad beans?'];
// Production: leave `maxRetries` at its default; 0 shows the unknown outcome at once.
const client = AlsoAskedClient.fromEnv({ maxRetries: 0 });

let search;
try {
  search = await client.performSearch(terms);
} catch (error) {
  if (!(error instanceof SearchOutcomeUnknownError)) {
    throw error;
  }
  console.log('Outcome unknown; resending with the same key');
  // The same terms in the same order, the same options and the key, before `error.retryBefore`.
  search = await client.performSearch(error.searchInputs.terms, {
    ...error.searchInputs.options,
    idempotencyKey: error.idempotencyKey,
  });
}
console.log(`Search ${search.id}: ${search.status}`);
// snippet:end
