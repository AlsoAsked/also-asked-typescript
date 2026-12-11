// The README's configuration: `fromEnv()` with client options.
// snippet:start configuration ctor.fromEnv op.getAccount
import { AlsoAskedClient, Environment } from 'alsoasked';

// `maxRetries: 0` turns the automatic retries off, for example in a test; the default is 2.
const client = AlsoAskedClient.fromEnv({ environment: Environment.SANDBOX, maxRetries: 0 });
const account = await client.getAccount();
console.log(`Credits: ${account.credits}`);
// snippet:end
