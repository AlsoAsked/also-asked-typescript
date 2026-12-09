// Inject a `fetch`; the SDK still sets the URL, headers, timeouts and `redirect: 'manual'` on every request.
// snippet:start custom_http_client option.httpClient
import { AlsoAskedClient } from 'alsoasked';

// A fetch that counts requests: any function with the platform's `fetch` signature works, for example
// one that routes through your own proxy agent.
let requests = 0;
const countingFetch: typeof fetch = async (input, init) => {
  requests += 1;
  return await fetch(input, init);
};

const client = AlsoAskedClient.fromEnv({ httpClient: countingFetch });
const account = await client.getAccount();
console.log(`Credits: ${account.credits} after ${requests} request`);
// snippet:end
