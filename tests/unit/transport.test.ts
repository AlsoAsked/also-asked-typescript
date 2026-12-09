import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIConnectionError,
  APIError,
  APITimeoutError,
  ConfigurationError,
  RateLimitError,
  SearchOutcomeUnknownError,
  UnexpectedResponseError,
  verifyWebhook,
} from '../../src/index.ts';
import { parseRetryAfter, Reply } from '../../src/internal/reply.ts';
import { RUNNING, SEARCH, scripted } from './support.ts';

const ACCOUNT = {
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
});

describe('limits on time', () => {
  it('ends startSearch with the outcome unknown when its 409 budget is spent', async () => {
    const { client } = scripted([
      {
        status: 409,
        body: { status: 'idempotency_key_in_progress', message: 'busy' },
        headers: { 'retry-after': '1' },
        delay: 16_000,
      },
    ]);
    await expect(client.startSearch('x')).rejects.toThrow('6 minutes');
  });

  it('cuts a backoff at the wait timeout and keeps the key', async () => {
    const { client } = scripted([{ fault: 'reset' }]);
    const error = await client
      .performSearch('x', { waitTimeout: 300 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect((error as SearchOutcomeUnknownError).idempotencyKey).toBe('key-1');
  });

  it('refuses at once when the wait timeout is zero', async () => {
    const { client, requests } = scripted([{ body: SEARCH }]);
    await expect(client.performSearch('x', { waitTimeout: 0 })).rejects.toBeInstanceOf(
      APITimeoutError,
    );
    expect(requests).toHaveLength(0);
  });

  it('raises the 429 when the wait timeout ends its sleep', async () => {
    const { client } = scripted([
      {
        status: 429,
        body: { status: 'rate_limit_exceeded', message: 'slow down' },
        headers: { 'retry-after': '30' },
      },
    ]);
    await expect(client.performSearch('x', { waitTimeout: 5000 })).rejects.toBeInstanceOf(
      RateLimitError,
    );
  });

  it('stops a body that arrives after the wait timeout', async () => {
    const { client } = scripted([{ body: SEARCH, bodyDelay: 5000 }], { maxRetries: 0 });
    await expect(client.performSearch('x', { waitTimeout: 1000 })).rejects.toBeInstanceOf(
      SearchOutcomeUnknownError,
    );
  });

  it('bounds a poll by the wait timeout', async () => {
    const { client } = scripted([{ body: RUNNING }]);
    await expect(client.waitForSearch(SEARCH.id, { waitTimeout: 7000 })).rejects.toMatchObject({
      searchId: SEARCH.id,
    });
  });
});

describe('cancellation', () => {
  it('rethrows the abort while it confirms a delete', async () => {
    const controller = new AbortController();
    const { client } = scripted([
      { status: 500, body: { status: 'internal_server', message: 'x' } },
      { status: 404, body: { status: 'not_found', message: 'gone' } },
      {
        before: () => {
          controller.abort();
        },
        body: { ...SEARCH, deleted: true },
      },
    ]);
    await expect(
      client.deleteSearch(SEARCH.id, { signal: controller.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('accepts a delete confirmed by a GET', async () => {
    const { client } = scripted([
      { status: 500, body: { status: 'internal_server', message: 'x' } },
      { status: 404, body: { status: 'not_found', message: 'gone' } },
      { body: { ...SEARCH, deleted: true } },
    ]);
    await expect(client.deleteSearch(SEARCH.id)).resolves.toMatchObject({ replayed: false });
  });
});

describe('Retry-After', () => {
  it('is unusable with an unparsable Date header', () => {
    const reply = new Reply(
      429,
      [
        ['Date', 'not a date'],
        ['Retry-After', 'Tue, 01 Dec 2026 12:00:07 GMT'],
      ],
      new Uint8Array(0),
      0,
    );
    expect(parseRetryAfter(reply, 0)).toBeNull();
  });

  it('is unusable when the date matches the form but is no date', () => {
    const reply = new Reply(
      429,
      [['Retry-After', 'Mon, 99 Dec 2026 99:99:99 GMT']],
      new Uint8Array(0),
      0,
    );
    expect(parseRetryAfter(reply, 0)).toBeNull();
  });
});

describe('webhook request form', () => {
  it('reads a null body as an empty one, then fails on the signature header', async () => {
    const request = { headers: { get: (): string | null => null }, body: null };
    await expect(verifyWebhook(request, '0'.repeat(96))).rejects.toMatchObject({
      reason: 'missing_header',
    });
  });

  it('refuses a blank signing key', async () => {
    const request = { headers: { get: (): string | null => null }, body: null };
    await expect(verifyWebhook(request, ' ')).rejects.toBeInstanceOf(ConfigurationError);
  });
});

describe('error classes defined by an app', () => {
  it('keep the ordinary instanceof rules', () => {
    class AppError extends APIError {}
    const error = new AppError('app');
    expect(error).toBeInstanceOf(AppError);
    expect(error).toBeInstanceOf(APIError);
    expect(new APIError('sdk')).not.toBeInstanceOf(AppError);
  });
});

describe('over a real socket', () => {
  let server: Server;
  let base = '';
  let hits = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      hits += 1;
      if (request.url === '/v1.1/search/slow') {
        setTimeout(() => {
          response.end('{}');
        }, 1000);
        return;
      }
      if (request.url === '/v1.1/account' && hits === 1) {
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end('{"message":"down"}');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(ACCOUNT));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1.1`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
  });

  it('retries after a real backoff and reads the account', async () => {
    hits = 0;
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
    hits = 0;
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
    hits = 1;
    try {
      expect((await AlsoAskedClient.fromEnv().getAccount()).credits).toBe(110);
    } finally {
      delete process.env['ALSOASKED_API_KEY'];
      delete process.env['ALSOASKED_BASE_URL'];
    }
    expect(() => AlsoAskedClient.fromEnv()).toThrow(ConfigurationError);
  });
});
