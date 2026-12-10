import { describe, expect, it } from 'vitest';
import {
  APITimeoutError,
  InvalidArgumentError,
  NotFoundError,
  RateLimitError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
  ServerError,
} from '../../src/index.ts';
import { RUNNING, SEARCH, scripted } from './support.ts';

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

describe('a poll after a lost POST', () => {
  const lost = { fault: 'reset' as const };
  const started = { status: 200, body: RUNNING };

  it('reports the poll’s own error, not an unknown POST outcome', async () => {
    const gone = { status: 404, body: { status: 'not_found', message: 'gone' } };
    const notFound = scripted([lost, started, gone], { maxRetries: 2 });
    await expect(notFound.client.performSearch(['a', 'b'])).rejects.toBeInstanceOf(NotFoundError);
    const broken = { status: 500, body: { status: 'internal_server', message: 'x' } };
    const down = scripted([lost, started, broken], { maxRetries: 2 });
    await expect(down.client.performSearch(['a', 'b'])).rejects.toBeInstanceOf(ServerError);
  });

  it('ends a wait on the known search with SearchWaitTimeoutError', async () => {
    const slow = { status: 429, body: 'slow', headers: { 'retry-after': '900' } };
    const { client } = scripted([lost, started, slow]);
    await expect(client.performSearch(['a', 'b'], { waitTimeout: 60_000 })).rejects.toBeInstanceOf(
      SearchWaitTimeoutError,
    );
  });
});

describe('waitTimeout', () => {
  it('refuses a waitTimeout that is NaN or negative before sending anything', async () => {
    for (const waitTimeout of [Number.NaN, -5]) {
      const { client, requests } = scripted([{ body: RUNNING }]);
      await expect(client.performSearch('a', { waitTimeout })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      await expect(client.waitForSearch('abc', { waitTimeout })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      expect(requests).toHaveLength(0);
    }
  });
});
