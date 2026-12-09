import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIConnectionError,
  ConfigurationError,
  InvalidArgumentError,
  UnexpectedResponseError,
  verifyWebhook,
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
} from '../../src/index.ts';
import { Exchange, requestSpec } from '../../src/internal/call.ts';
import { Reply } from '../../src/internal/reply.ts';
import { ResponseErrors } from '../../src/internal/response-errors.ts';
import { decodeOrUnexpected } from '../../src/internal/search-flow.ts';
import { sampleWebhookBody, signWebhookForTesting } from '../../src/testing.ts';
import { verifyWebhookAt } from '../../src/webhooks.ts';
import { scripted } from './support.ts';

const KEY =
  'a4eada62142bd9a915beed71244e83bb7651c34e0d1d29f30c40ed07480134d41b3844904db156b903ec130d1cb0a5cf';
const GZIP = { 'content-encoding': 'gzip' };

describe('configuration', () => {
  it('refuses a key or suffix a header cannot carry, before any request', () => {
    for (const make of [
      () => new AlsoAskedClient('aa-sandbox-ab\u2192cd'),
      () => new AlsoAskedClient('aa-sandbox-abcd', { userAgentSuffix: 'my-app \u{1F680}' }),
    ]) {
      expect(make).toThrow(ConfigurationError);
    }
    expect(() => new AlsoAskedClient('aa-sandbox-ab\u2192cd')).not.toThrow(/\u2192/u);
  });

  it('leaves the client usable after close', async () => {
    const { client } = scripted([{ body: { id: 'x', credits: 1 } }]);
    client.close();
    client.close();
    expect((await client.getAccount()).credits).toBe(1);
  });
});

describe('responses', () => {
  it('treats a complete compressed body that is not JSON as an unexpected response', async () => {
    for (const body of ['<html>maintenance</html>', '"ok"', '42']) {
      const { client, requests } = scripted([{ body, headers: GZIP }]);
      await expect(client.getAccount()).rejects.toBeInstanceOf(UnexpectedResponseError);
      expect(requests).toHaveLength(1);
    }
  });

  it('treats a compressed body cut inside a JSON document as a cut-off transfer', async () => {
    const cuts = [
      '  {"id":"x"',
      '[1,2  \n',
      '{"credits":5,"rate_limit":{"limit":10}',
      '{"name":"a \\"quoted\\" brace }',
    ];
    for (const body of cuts) {
      const { client } = scripted([{ body, headers: GZIP }], { maxRetries: 0 });
      await expect(client.getAccount()).rejects.toBeInstanceOf(APIConnectionError);
    }
  });

  it('reads a complete compressed body whose strings hold braces and quotes', async () => {
    const account = {
      id: '6G8QgoK9ar0E1pB7Rl0LN5mxljdAvBWb',
      name: 'a}"b\\',
      email: 'example@example.com',
      plan_type: 'pro',
      credits: 110,
      web_credits: 100,
      api_credits: 10,
      credits_reset_at: '2023-02-01T00:00:00+00:00',
      registered_at: '2023-01-01T00:00:00+00:00',
    };
    const { client } = scripted([{ body: `\n${JSON.stringify(account)}\n`, headers: GZIP }]);
    expect((await client.getAccount()).credits).toBe(110);
  });

  it('names the endpoint without its query in an error message', async () => {
    const { client } = scripted([{ status: 503, body: 'down' }], { maxRetries: 0 });
    const error = await client
      .listSearches({ page: 2, count: 5 })
      .catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toContain('?page');
    expect(String((error as Error).message)).toContain('GET /search.');
  });

  it('rethrows a decoder bug instead of calling it the server’s fault', () => {
    const exchange = new Exchange(
      requestSpec(
        { requestTimeout: 1, timeoutIsDefault: true, maxRetries: 0, maxRetryWait: 0 },
        { method: 'GET', path: '/account' },
      ),
    );
    const reply = new Reply(200, [], new TextEncoder().encode('{}'), 0);
    expect(() =>
      decodeOrUnexpected(new ResponseErrors(() => 0), exchange, reply, () => {
        throw new TypeError('a bug');
      }),
    ).toThrow(TypeError);
  });
});

describe('request calls over real HTTP', () => {
  it('does not retry a header value fetch refuses as a lost connection', async () => {
    let hits = 0;
    const server = createServer((_request, response) => {
      hits += 1;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      expect(
        () =>
          new AlsoAskedClient('aa-sandbox-ab\u2192cd', {
            baseUrl: `http://127.0.0.1:${String(port)}`,
          }),
      ).toThrow(ConfigurationError);
      expect(hits).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe('webhook inputs', () => {
  const NOW = 1_796_126_400;

  it('takes the first of a repeated header that the server joined into one string', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, KEY, new Date(NOW * 1000));
    const joined = {
      'x-alsoasked-signature': `${headers['x-alsoasked-signature'] ?? ''}, ${'0'.repeat(96)}`,
      'x-alsoasked-timestamp': [`${headers['x-alsoasked-timestamp'] ?? ''}, 1`],
    };
    await expect(verifyWebhookAt(() => NOW, body, joined, KEY)).resolves.toBeDefined();
  });

  it('verifies the headers of a real request that repeats the signature header', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, KEY, new Date(NOW * 1000));
    const server = createServer((request, response) => {
      verifyWebhookAt(() => NOW, body, request.headers, KEY).then(
        (event) => {
          response.writeHead(204, { 'x-event': event.eventId ?? '' }).end();
        },
        () => {
          response.writeHead(401).end();
        },
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const answer = await new Promise<number>((resolve, reject) => {
        const outgoing = httpRequest(
          {
            port,
            method: 'POST',
            headers: {
              'x-alsoasked-signature': [headers['x-alsoasked-signature'] ?? '', '0'.repeat(96)],
              'x-alsoasked-timestamp': headers['x-alsoasked-timestamp'] ?? '',
            },
          },
          (incoming) => {
            incoming.resume();
            resolve(incoming.statusCode ?? 0);
          },
        );
        outgoing.on('error', reject);
        outgoing.end(body);
      });
      expect(answer).toBe(204);
    } finally {
      server.close();
    }
  });

  it('refuses a body cap that is not a non-negative integer', async () => {
    const request = (): Request =>
      new Request('https://example.com/webhook', { method: 'POST', body: '{}' });
    for (const maxBodyBytes of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
      await expect(verifyWebhook(request(), KEY, { maxBodyBytes })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
    }
    await expect(verifyWebhook(request(), KEY, { maxBodyBytes: 1 })).rejects.toBeInstanceOf(
      WebhookBodyTooLargeError,
    );
  });

  it('points an Express request at express.raw instead of crashing', async () => {
    const expressRequest = { headers: { 'x-alsoasked-signature': 'x' }, body: { parsed: true } };
    await expect(verifyWebhook(expressRequest as unknown as Request, KEY)).rejects.toThrow(
      'express.raw',
    );
  });
});

describe('v1 webhook bodies', () => {
  const NOW = 1_796_126_400;

  it('reports a v1 body whose queries or results have the wrong shape as malformed', async () => {
    const shapes = [
      '"queries":"x"',
      '"queries":[1]',
      '"queries":[{"term":"a","results":"x"}]',
      '"queries":[{"term":"a","results":[1]}]',
    ];
    for (const shape of shapes) {
      const body = new TextEncoder().encode(
        `{"id":"9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba","status":"success",${shape}}`,
      );
      const headers = await signWebhookForTesting(body, KEY, new Date(NOW * 1000));
      await expect(verifyWebhookAt(() => NOW, body, headers, KEY)).rejects.toBeInstanceOf(
        WebhookMalformedBodyError,
      );
    }
  });
});
