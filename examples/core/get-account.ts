// Print the account's credits and plan.
// snippet:start get_account op.getAccount
import { AlsoAskedClient } from 'alsoasked';

const client = AlsoAskedClient.fromEnv();
const account = await client.getAccount();

console.log(`Plan: ${account.planType}`);
console.log(
  `Credits: ${account.credits} (plan ${account.planCredits}, pay as you go ${account.payAsYouGoCredits})`,
);
if (account.meta.rateLimit !== undefined) {
  console.log(
    `Rate limit: ${account.meta.rateLimit.remaining} of ${account.meta.rateLimit.limit} left`,
  );
}
// snippet:end
