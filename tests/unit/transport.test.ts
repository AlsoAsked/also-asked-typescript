import { inspect } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIConnectionError,
  APITimeoutError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
  UnexpectedResponseError,
} from '../../src/index.ts';
import { Exchange, requestSpec } from '../../src/internal/call.ts';
import { decodeSearch } from '../../src/internal/decode.ts';
import { Reply } from '../../src/internal/reply.ts';
import { RequestErrors } from '../../src/internal/request-errors.ts';
import { decodeOrUnexpected } from '../../src/internal/search-flow.ts';
import { ACCOUNT, GZIP, listen, SEARCH, scripted } from './support.ts';

/** The headers of an answered attempt: every ID and limit, and a Retry-After. */
const ANSWERED = {
  'x-request-id': 'req_1',
  'cf-ray': 'ray-1',
  'x-alsoasked-credits': '995',
  'x-ratelimit-limit': '200',
  'x-ratelimit-remaining': '199',
  'x-ratelimit-reset': '1796126700',
  'retry-after': '2',
};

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

  it('records the Cloudflare body Ray ID of every attempt in order', async () => {
    const { client } = scripted(
      [
        { status: 502, body: { status: 502, error_code: 502, ray_id: 'body-a' } },
        { status: 502, body: { status: 502, error_code: 502, ray_id: 'body-b' } },
      ],
      { maxRetries: 1 },
    );
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      rayId: 'body-b',
      rayIds: ['body-a', 'body-b'],
      attempts: 2,
    });
    expect((error as Error).message).toContain('No request ID; Ray ID body-b');
  });

  it('keeps a header Ray ID and a later body Ray ID in order', async () => {
    const { client } = scripted(
      [
        {
          status: 503,
          body: { status: 503, ray_id: 'ignored-body' },
          headers: { 'cf-ray': 'header-a' },
        },
        { status: 503, body: { status: 503, ray_id: 'body-b' } },
      ],
      { maxRetries: 1 },
    );
    await expect(client.getAccount()).rejects.toMatchObject({
      rayId: 'body-b',
      rayIds: ['header-a', 'body-b'],
    });
  });

  it('records a redirect body Ray ID when no CF-Ray header is sent', async () => {
    const { client } = scripted([
      {
        status: 302,
        body: { status: 302, ray_id: 'redirect-ray' },
        headers: { location: 'https://elsewhere.example/v1.1/account' },
      },
    ]);
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnexpectedResponseError);
    expect(error).toMatchObject({
      statusCode: 302,
      rayId: 'redirect-ray',
      rayIds: ['redirect-ray'],
    });
    expect((error as Error).message).toContain('No request ID; Ray ID redirect-ray');
  });

  it('validates a body Ray ID like a header and ignores a 2xx body Ray ID', async () => {
    for (const rayId of ['', 'a,b', false, 1.5, 1, 1.0, 1e3, 12_345]) {
      const { client } = scripted(
        [{ status: 502, body: { status: 502, error_code: 502, ray_id: rayId } }],
        { maxRetries: 0 },
      );
      await expect(client.getAccount()).rejects.toMatchObject({ rayIds: [] });
    }
    const successBody = scripted([{ status: 200, body: { ray_id: 'ignored' } }], {
      maxRetries: 0,
    });
    const successError = await successBody.client.getAccount().catch((caught: unknown) => caught);
    expect(successError).toMatchObject({ rayIds: [] });
    expect(successError).not.toHaveProperty('rayId');
  });

  it('counts a compressed 2xx body that stops short of a JSON document as a cut-off transfer', async () => {
    const encoded = { 'content-encoding': 'gzip' };
    const cut = scripted([{ body: '{"id":"x"', headers: encoded }], { maxRetries: 0 });
    await expect(cut.client.getAccount()).rejects.toBeInstanceOf(APIConnectionError);
    const whole = scripted([{ body: `${JSON.stringify(ACCOUNT)}\n`, headers: encoded }]);
    expect((await whole.client.getAccount()).credits).toBe(110);
  });

  it('leaves location off a decode failure even when the response has a Location header', async () => {
    const { client } = scripted([
      {
        status: 200,
        body: { not: 'an account' },
        headers: { location: 'https://example.test/else' },
      },
    ]);
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnexpectedResponseError);
    expect(error).not.toHaveProperty('location');
  });

  it('raises UnexpectedResponseError for a 2xx that is not JSON', async () => {
    const { client } = scripted([
      { body: 'plain text', headers: { 'content-type': 'text/plain' } },
    ]);
    await expect(client.getAccount()).rejects.toBeInstanceOf(UnexpectedResponseError);
  });

  it('raises UnexpectedResponseError for a 2xx whose Content-Encoding the stack left undecoded', async () => {
    const { client, requests } = scripted([
      { body: ACCOUNT, headers: { 'content-encoding': 'x-unknown' } },
    ]);
    await expect(client.getAccount()).rejects.toThrow(
      expect.objectContaining({
        name: 'UnexpectedResponseError',
        message: expect.stringContaining('x-unknown'),
      }),
    );
    expect(requests).toHaveLength(1);
  });

  it('treats rate-limit and credits headers beyond what every language holds as missing', async () => {
    const { client } = scripted([
      {
        body: ACCOUNT,
        headers: {
          'x-alsoasked-credits': '9007199254740992',
          'x-ratelimit-limit': '200',
          'x-ratelimit-remaining': '199',
          'x-ratelimit-reset': '253402300800',
        },
      },
      {
        body: ACCOUNT,
        headers: {
          'x-alsoasked-credits': '9007199254740991',
          'x-ratelimit-limit': '200',
          'x-ratelimit-remaining': '199',
          'x-ratelimit-reset': '253402300799',
        },
      },
    ]);
    const beyond = await client.getAccount();
    expect(beyond.meta.credits).toBeUndefined();
    expect(beyond.meta.rateLimit).toBeUndefined();
    const edge = await client.getAccount();
    expect(edge.meta.credits).toBe(Number.MAX_SAFE_INTEGER);
    expect(edge.meta.rateLimit?.resetAt.toISOString()).toBe('9999-12-31T23:59:59.000Z');
  });

  it('gives an unknown-endpoint error the API message with no advice of its own', async () => {
    const message =
      'The AlsoAsked API has no endpoint at this path. Check that the URL includes the API version.';
    const { client } = scripted([{ status: 404, body: { status: 'unknown_endpoint', message } }]);
    const error = (await client.getAccount().catch((caught: unknown) => caught)) as Error;
    expect(error.name).toBe('UnknownEndpointError');
    expect(error.message).toContain(message);
    expect(error.message).not.toContain('base URL');
  });

  it('retries a 5xx, then raises an APIError that says it is retryable', async () => {
    const { client, requests } = scripted([{ status: 503, body: 'down' }], { maxRetries: 1 });
    await expect(client.getAccount()).rejects.toMatchObject({ retryable: true, attempts: 2 });
    expect(requests).toHaveLength(2);
  });

  it('treats a 6xx as an unretried, non-retryable APIError', async () => {
    // `Response` refuses a status outside 200-599, so the fake response carries 600 on its own property.
    const response = new Response('down', {
      status: 500,
      headers: { 'content-type': 'text/plain' },
    });
    Object.defineProperty(response, 'status', { value: 600 });
    let requests = 0;
    const client = new AlsoAskedClient('aa-sandbox-unit0000000000000000000000000000000000', {
      httpClient: () => {
        requests += 1;
        return Promise.resolve(response);
      },
      maxRetries: 2,
    });
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      name: 'APIError',
      statusCode: 600,
      retryable: false,
      attempts: 1,
    });
    expect(requests).toBe(1);
  });

  it('gives an error without a response of its own the last request ID the call saw', async () => {
    const { client } = scripted(
      [
        { status: 500, body: { status: 'internal_server' }, headers: { 'x-request-id': 'req_1' } },
        { fault: 'reset' },
      ],
      { maxRetries: 1 },
    );
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(APIConnectionError);
    expect(error).toMatchObject({ requestId: 'req_1', requestIds: ['req_1'] });
  });

  it("gives an error without a response of its own the metadata of the request's last response", async () => {
    const { client } = scripted(
      [{ status: 500, body: { status: 'internal_server' }, headers: ANSWERED }, { fault: 'reset' }],
      { maxRetries: 1 },
    );
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(APIConnectionError);
    expect(error).toMatchObject({
      requestId: 'req_1',
      rayId: 'ray-1',
      credits: 995,
      rateLimit: { limit: 200, remaining: 199 },
      retryAfter: 2000,
    });
  });

  it('takes that metadata from the last response alone, never field by field from earlier ones', async () => {
    const { client } = scripted(
      [
        { status: 500, body: { status: 'internal_server' }, headers: ANSWERED },
        { status: 500, body: { status: 'internal_server' }, headers: { 'x-request-id': 'req_2' } },
        { fault: 'reset' },
      ],
      { maxRetries: 2 },
    );
    const error = (await client
      .getAccount()
      .catch((caught: unknown) => caught)) as APIConnectionError;
    expect(error).toBeInstanceOf(APIConnectionError);
    expect(error.requestId).toBe('req_2');
    expect([error.rayId, error.credits, error.rateLimit, error.retryAfter]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('gives an unknown outcome without a response the metadata of the last response', async () => {
    const { client } = scripted(
      [{ status: 500, body: { status: 'internal_server' }, headers: ANSWERED }, { fault: 'reset' }],
      { maxRetries: 1 },
    );
    const error = await client.startSearch('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect(error).toMatchObject({ requestId: 'req_1', rayId: 'ray-1', credits: 995 });
  });

  it('lets a typed body prove that no search exists only on its own status', async () => {
    const cases: readonly [number, string, boolean][] = [
      [400, 'invalid_body', false],
      [402, 'insufficient_credits', false],
      [422, 'validation', false],
      [503, 'invalid_body', true],
      [404, 'insufficient_credits', true],
      [400, 'insufficient_credits', true],
    ];
    for (const [status, type, unknown] of cases) {
      for (const call of ['startSearch', 'performSearch'] as const) {
        const { client } = scripted([{ fault: 'reset' }, { status, body: { status: type } }], {
          maxRetries: 1,
        });
        const error = await client[call]('x').catch((caught: unknown) => caught);
        expect(error instanceof SearchOutcomeUnknownError, `${call} ${status} ${type}`).toBe(
          unknown,
        );
      }
    }
  });

  it("gives a wait timeout after an answered poll attempt that poll's metadata", async () => {
    const { client } = scripted([
      { status: 500, body: { status: 'internal_server' }, headers: ANSWERED },
      { fault: 'reset', delay: 9000 },
    ]);
    const error = await client
      .waitForSearch('s1', { waitTimeout: 10_000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchWaitTimeoutError);
    expect(error).toMatchObject({ requestId: 'req_1', rayId: 'ray-1', credits: 995 });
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
      decodeOrUnexpected(new RequestErrors(), { exchange, reply }, () => {
        throw new TypeError('a bug');
      }),
    ).toThrow(TypeError);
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

  it('wraps a non-null non-Error thrown by an injected fetch as an Error cause and leaves null as no cause', async () => {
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

  it('throws at once when an injected fetch returns a value that is not a Response', async () => {
    let calls = 0;
    const httpClient = (): Promise<Response> => {
      calls += 1;
      return Promise.resolve(undefined as unknown as Response);
    };
    const client = new AlsoAskedClient('aa-sandbox-badresponse0000000000', {
      httpClient,
      maxRetries: 2,
    });
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain('did not return a Response');
    expect(calls).toBe(1);
  });

  it('raises SearchOutcomeUnknownError when an injected fetch returns a non-Response during a search POST', async () => {
    const afterReset = scripted([{ fault: 'reset' }, { badResponse: true }], { maxRetries: 1 });
    const error = await afterReset.client.performSearch('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect(error).toMatchObject({ idempotencyKey: 'key-1', attempts: 2 });
    expect((error as Error).cause).toBeInstanceOf(TypeError);
    expect((error as Error).cause).toMatchObject({
      name: 'TypeError',
      message: 'The httpClient did not return a Response.',
    });
    expect(afterReset.requests).toHaveLength(2);

    const first = scripted([{ badResponse: true }], { maxRetries: 2 });
    const firstError = await first.client.performSearch('x').catch((caught: unknown) => caught);
    expect(firstError).toBeInstanceOf(SearchOutcomeUnknownError);
    expect(firstError).toMatchObject({ idempotencyKey: 'key-1', attempts: 1 });
    expect((firstError as Error).cause).toBeInstanceOf(TypeError);
    expect(first.requests).toHaveLength(1);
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
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort('stop');
    }, 50);
    await expect(client.getSearch('slow', { signal: controller.signal })).rejects.toBe('stop');
    expect(hits).toBe(1);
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

describe('timeouts through an injected fetch', () => {
  it('stays a timeout when the fetch rejects with its own abort error', async () => {
    const httpClient = (_url: unknown, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted by the fetch', 'AbortError'));
        });
      });
    const client = new AlsoAskedClient('aa-sandbox-abort00000000000000', {
      httpClient,
      requestTimeout: 30,
      maxRetries: 0,
    });
    await expect(client.getAccount()).rejects.toBeInstanceOf(APITimeoutError);
  });
});

describe('what is parsed', () => {
  it('treats a 2xx body with error-like fields as a successful account', async () => {
    const { client } = scripted([
      {
        body: {
          ...ACCOUNT,
          status: 'internal_server',
          message: 'not an error body on a 2xx',
        },
      },
    ]);
    const account = await client.getAccount();
    expect(account).toMatchObject({ id: ACCOUNT.id, credits: 110 });
  });
});

describe('response headers and bodies', () => {
  it('counts a repeated X-Request-Id or CF-Ray, which fetch joins with a comma, as missing', async () => {
    const { client } = scripted([
      { body: ACCOUNT, headers: { 'x-request-id': 'req_1, req_2', 'cf-ray': 'ray-1, ray-2' } },
    ]);
    const account = await client.getAccount();
    expect(account.meta.requestId).toBeUndefined();
    expect(account.meta.rayId).toBeUndefined();
  });

  it('reads Idempotent-Replayed as true only for a trimmed true in any ASCII case', async () => {
    const replayed = async (value: string): Promise<boolean> => {
      const { client } = scripted([{ body: SEARCH, headers: { 'idempotent-replayed': value } }]);
      const search = await client.getSearch(SEARCH.id);
      return search.meta?.replayed === true;
    };
    for (const value of ['true', 'True', 'TRUE', ' \ttrue\t ']) {
      expect(await replayed(value)).toBe(true);
    }
    for (const value of ['1', 'yes', 'false', '', 'true, true']) {
      expect(await replayed(value)).toBe(false);
    }
  });

  it('raises RateLimitError for any 429, keeping the body type', async () => {
    for (const status of ['not_found', 'too_many_requests']) {
      const { client } = scripted([{ status: 429, body: { status, message: 'Slow down.' } }], {
        maxRetries: 0,
      });
      await expect(client.getAccount()).rejects.toMatchObject({
        name: 'RateLimitError',
        type: status,
        retryable: true,
      });
    }
  });

  it('keeps a leading byte order mark in an untyped error body excerpt', async () => {
    const { client, requests } = scripted(
      [
        {
          status: 500,
          body: '\ufeffblocked',
          headers: { 'content-type': 'text/plain' },
        },
      ],
      { maxRetries: 0 },
    );
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      name: 'APIError',
      statusCode: 500,
      contentType: 'text/plain',
      bodyExcerpt: '\ufeffblocked',
      retryable: true,
      attempts: 1,
    });
    expect(requests).toHaveLength(1);
  });

  it('raises UnexpectedResponseError for a 2xx body that starts with a byte order mark', async () => {
    const { client } = scripted([
      { body: `﻿${JSON.stringify(ACCOUNT)}`, headers: { 'content-type': 'application/json' } },
    ]);
    const error = await client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnexpectedResponseError);
    expect(error).toMatchObject({ bodyExcerpt: `﻿${JSON.stringify(ACCOUNT)}` });
  });

  it('decodes a timestamp only from RFC 3339 with a zone, truncating its fraction', () => {
    const decoded = (value: unknown): string | null =>
      decodeSearch(
        { id: 'x', created_at: value, cached_at: value },
        null,
      ).cachedAt?.toISOString() ?? null;
    expect(decoded('2026-12-01T17:30:00+05:30')).toBe('2026-12-01T12:00:00.000Z');
    expect(decoded('2026-11-30t23:00:00-13:00')).toBe('2026-12-01T12:00:00.000Z');
    expect(decoded('2026-12-01T12:00:00.9999999z')).toBe('2026-12-01T12:00:00.999Z');
    expect(decoded('0001-01-01T00:00:00Z')).toBe('0001-01-01T00:00:00.000Z');
    expect(decoded('9999-12-31T23:59:59Z')).toBe('9999-12-31T23:59:59.000Z');
    for (const value of [
      '2026-12-01T12:00:00',
      '2026-12-01',
      'Tue, 01 Dec 2026 12:00:00 GMT',
      '2026-12-01 12:00:00+00:00',
      '2026-02-30T12:00:00Z',
      '2026-12-01T24:00:00Z',
      '2026-12-01T12:00:00+00:60',
      '2026-12-01T12:00:00+01:60',
      '2026-12-01T12:00:00+00:99',
      '2026-12-01T12:00:00+24:00',
      '0001-01-01T00:00:00+01:00',
      '9999-12-31T23:59:59-01:00',
      1_796_126_400,
    ]) {
      expect(decoded(value)).toBeNull();
      expect(decodeSearch({ id: 'x', created_at: value }, null).createdAt.getTime()).toBe(0);
    }
  });
});
