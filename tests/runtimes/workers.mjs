// Runs the packed tarball in workerd, the Cloudflare Workers runtime, through Miniflare: the Worker verifies a
// signed webhook with the request overload and makes an account call through an injected `httpClient`.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';

const dist = new URL('./node_modules/alsoasked/dist/', import.meta.url);
const modules = readdirSync(dist)
  .filter((name) => name.endsWith('.js'))
  .map((name) => ({
    type: 'ESModule',
    path: `./alsoasked/${name}`,
    contents: readFileSync(new URL(name, dist), 'utf8'),
  }));

const script = `
import { AlsoAskedClient, verifyWebhook } from './alsoasked/index.js';
import { sampleWebhookBody, signWebhookForTesting } from './alsoasked/testing.js';

export default {
  async fetch() {
    const signingKey = '0'.repeat(96);
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, signingKey);
    const request = new Request('https://example.com/webhook', { method: 'POST', headers, body });
    const event = await verifyWebhook(request, signingKey);
    const client = new AlsoAskedClient('aa-sandbox-0000000000000000', {
      httpClient: () => Promise.resolve(Response.json({
        id: '6G8QgoK9ar0E1pB7Rl0LN5mxljdAvBWb', name: 'Example', email: 'example@example.com', plan_type: 'pro',
        credits: 110, web_credits: 100, api_credits: 10,
        credits_reset_at: '2023-02-01T00:00:00+00:00', registered_at: '2023-01-01T00:00:00+00:00',
      })),
    });
    const account = await client.getAccount();
    return Response.json({ eventId: event.eventId, credits: account.credits });
  },
};
`;

const miniflare = new Miniflare({
  modules: [{ type: 'ESModule', path: './worker.js', contents: script }, ...modules],
  compatibilityDate: '2026-07-01',
});
try {
  const response = await miniflare.dispatchFetch('http://localhost/');
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.credits, 110);
  assert.equal(result.eventId, 'k3N8y7xBDvJMlXgy19pzKr14jGZamoQg');
  console.log('ok');
} finally {
  await miniflare.dispose();
}
