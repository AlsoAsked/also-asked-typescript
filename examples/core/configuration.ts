// The README's configuration: `fromEnv()` with client options.
// snippet:start configuration ctor.fromEnv op.getAccount
import { AlsoAskedClient, Environment } from 'alsoasked';

const client = AlsoAskedClient.fromEnv({ environment: Environment.SANDBOX, maxRetries: 0 });
const account = await client.getAccount();
console.log(`Credits: ${account.credits}`);
// snippet:end
