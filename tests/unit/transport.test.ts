import process from 'node:process';
import { inspect } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIConnectionError,
  APITimeoutError,
  ConfigurationError,
  UnexpectedResponseError,
} from '../../src/index.ts';
import { Exchange, requestSpec } from '../../src/internal/call.ts';
import { Reply } from '../../src/internal/reply.ts';
import { ResponseErrors } from '../../src/internal/response-errors.ts';
import { decodeOrUnexpected } from '../../src/internal/search-flow.ts';
import { ACCOUNT, GZIP, listen, scripted } from './support.ts';

describe('responses', () => {
  it('reads the Ray ID of a Cloudflare JSON body when no header has one', async () => {
    const { client } = scripted(
      [{ status: 502, body: { status: 502, error_code: 502, ray_id: 'abc' } }],
      {
        maxRetries: 0,
      },
    );
    await expect(client.getAccount()).rejects.toMatchObject({ rayId: 'abc', rayIds: ['abc'] });
  });

  it('counts a compressed 2xx body that stops short of a JSON document as a cut-off transfer', async () => {
    const encoded = { 'content-encoding': 'gzip' };
    const cut = scripted([{ body: '{"id":"x"', headers: encoded }], { maxRetries: 0 });
    await expect(cut.client.getAccount()).rejects.toBeInstanceOf(APIConnectionError);
    const whole = scripted([{ body: `${JSON.stringify(ACCOUNT)}\n`, headers: encoded }]);
    expect((await whole.client.getAccount()).credits).toBe(110);
  });

  it('raises UnexpectedResponseError for a 2xx that is not JSON', async () => {
    const { client } = scripted([
      { body: 'plain text', headers: { 'content-type': 'text/plain' } },
    ]);
    await expect(client.getAccount()).rejects.toBeInstanceOf(UnexpectedResponseError);
  });

  it('retries a 5xx, then raises an APIError that says it is retryable', async () => {
    const { client, requests } = scripted([{ status: 503, body: 'down' }], { maxRetries: 1 });
    await expect(client.getAccount()).rejects.toMatchObject({ retryable: true, attempts: 2 });
    expect(requests).toHaveLength(2);
  });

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
      decodeOrUnexpected(new ResponseErrors(() => 0), { exchange, reply }, () => {
        throw new TypeError('a bug');
      }),
    ).toThrow(TypeError);
  });
});

describe('request calls over real HTTP', () => {
  it('sends nothing to a server when the API key is not one a header can carry', async () => {
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      response.end();
    });
    try {
      expect(() => new AlsoAskedClient('aa-sandbox-ab\u2192cd', { baseUrl: server.base })).toThrow(
        ConfigurationError,
      );
      expect(hits).toBe(0);
    } finally {
      await server.close();
    }
  });
});

describe('an injected fetch', () => {
  it('keeps the API key out of util.inspect when an injected fetch throws the request', async () => {
    const key = 'aa-sandbox-secretkey0000000000';
    const httpClient = (_url: unknown, init?: RequestInit): Promise<Response> =>
      Promise.reject(
        Object.assign(new TypeError('fetch failed'), {
          init,
          request: new Request('https://x.example', init),
        }),
      );
    const client = new AlsoAskedClient(key, { httpClient, maxRetries: 0 });
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(APIConnectionError);
    expect(inspect(error, { depth: 10, showHidden: true })).not.toContain(key);
  });

  it('wraps a thing an injected fetch throws that is not an Error as an Error cause', async () => {
    for (const thrown of ['boom', 42, null]) {
      const httpClient = (): Promise<Response> => Promise.reject(thrown);
      const client = new AlsoAskedClient('aa-sandbox-thrown0000000000000', {
        httpClient,
        maxRetries: 0,
      });
      const error = await client.getAccount().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(APIConnectionError);
      const { cause } = error as APIConnectionError;
      if (thrown === null) {
        expect(cause).toBeNull();
      } else {
        expect(cause).toBeInstanceOf(Error);
      }
    }
  });

  it('treats an answer from an injected fetch that followed a redirect as a redirect', async () => {
    const httpClient = (): Promise<Response> => {
      const response = Response.json({ id: 'x', credits: 1 });
      Object.defineProperty(response, 'redirected', { value: true });
      Object.defineProperty(response, 'url', { value: 'https://other.example/account' });
      return Promise.resolve(response);
    };
    const client = new AlsoAskedClient('aa-sandbox-redir0000000000000', { httpClient });
    await expect(client.getAccount()).rejects.toMatchObject({
      constructor: UnexpectedResponseError,
      location: 'https://other.example/account',
    });
  });
});

describe('over a real socket', () => {
  let server: LocalServer;
  let base = '';
  let hits = 0;
  // The next account request is answered 503 once, so a retry has something to recover from.
  let failNextAccount = false;

  beforeAll(async () => {
    server = await listen((request, response) => {
      hits += 1;
      if (request.url === '/v1.1/search/slow') {
        setTimeout(() => {
          response.end('{}');
        }, 1000);
        return;
      }
      if (request.url === '/v1.1/account' && failNextAccount) {
        failNextAccount = false;
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end('{"message":"down"}');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(ACCOUNT));
    });
    ({ base } = server);
  });

  beforeEach(() => {
    hits = 0;
    failNextAccount = false;
  });

  afterAll(async () => {
    await server.close();
  });

  it('retries after a real backoff and reads the account', async () => {
    failNextAccount = true;
    const client = new AlsoAskedClient('aa-sandbox-real00000000000000', {
      baseUrl: base,
      maxRetries: 1,
    });
    expect((await client.getAccount()).credits).toBe(110);
    expect(hits).toBe(2);
  });

  it('stops a request when its signal aborts', async () => {
    const client = new AlsoAskedClient('aa-sandbox-real00000000000000', { baseUrl: base });
    await expect(
      client.getSearch('slow', { signal: AbortSignal.timeout(50) }),
    ).rejects.toBeDefined();
  });

  it('times out with the real timer', async () => {
    const client = new AlsoAskedClient('aa-sandbox-real00000000000000', {
      baseUrl: base,
      requestTimeout: 100,
      maxRetries: 0,
    });
    await expect(client.getSearch('slow')).rejects.toBeInstanceOf(APITimeoutError);
  });

  it('sleeps on the real clock and honours a signal', async () => {
    failNextAccount = true;
    const client = new AlsoAskedClient('aa-sandbox-real00000000000000', {
      baseUrl: base,
      maxRetries: 2,
    });
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 50);
    await expect(client.getAccount({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('reads the key and base URL from the environment', async () => {
    process.env['ALSOASKED_API_KEY'] = 'aa-sandbox-env0000000000000000';
    process.env['ALSOASKED_BASE_URL'] = base;
    try {
      expect((await AlsoAskedClient.fromEnv().getAccount()).credits).toBe(110);
    } finally {
      delete process.env['ALSOASKED_API_KEY'];
      delete process.env['ALSOASKED_BASE_URL'];
    }
    expect(() => AlsoAskedClient.fromEnv()).toThrow(ConfigurationError);
  });
});

describe('timers', () => {
  it('keeps a requestTimeout above the timer limit from firing at once', async () => {
    const server = await listen((_request, response) => {
      response
        .setHeader('content-type', 'application/json')
        .end(JSON.stringify({ id: 'x', credits: 1 }));
    });
    try {
      const client = new AlsoAskedClient('aa-sandbox-big00000000000000', {
        baseUrl: server.base,
        requestTimeout: 2 ** 31,
        maxRetries: 0,
      });
      expect((await client.getAccount()).credits).toBe(1);
    } finally {
      await server.close();
    }
  });
});
