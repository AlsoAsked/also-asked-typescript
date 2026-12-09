'use strict';
// A CommonJS Jest project loads the packed tarball: the require branch of the package, the error brand inside
// Jest's module sandbox, a call through an injected fetch, and a signed webhook.
const {
  AlsoAskedClient,
  AlsoAskedError,
  ConfigurationError,
  isAlsoAskedError,
  verifyWebhook,
} = require('alsoasked');
const { sampleWebhookBody, signWebhookForTesting } = require('alsoasked/testing');

const account = {
  id: '6G8QgoK9ar0E1pB7Rl0LN5mxljdAvBWb',
  name: 'Example',
  email: 'example@example.com',
  plan_type: 'pro',
  credits: 110,
  web_credits: 100,
  api_credits: 10,
  credits_reset_at: '2023-02-01T00:00:00+00:00',
  registered_at: '2023-01-01T00:00:00+00:00',
};

describe('alsoasked from CommonJS', () => {
  it('calls the API through an injected fetch', async () => {
    const client = new AlsoAskedClient('aa-sandbox-jest0000000000000000', {
      httpClient: () => Promise.resolve(Response.json(account)),
    });
    expect((await client.getAccount()).credits).toBe(110);
  });

  it('raises branded errors that survive the sandbox', () => {
    expect(() => new AlsoAskedClient('')).toThrow(ConfigurationError);
    try {
      new AlsoAskedClient('');
    } catch (error) {
      expect(error).toBeInstanceOf(AlsoAskedError);
      expect(isAlsoAskedError(error)).toBe(true);
    }
  });

  it('verifies a signed webhook', async () => {
    const key = '0'.repeat(96);
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, key);
    const event = await verifyWebhook(body, headers, key);
    expect(event.search.isComplete).toBe(true);
  });
});
