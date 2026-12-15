import { describe, expect, it } from 'vitest';
import {
  APIError,
  APITimeoutError,
  InvalidArgumentError,
  NotFoundError,
  RateLimitError,
  SearchDeletedError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
  ServerError,
} from '../../src/index.ts';
import { RUNNING, SEARCH, scripted } from './support.ts';

describe('limits on time', () => {
  it("keeps the 409 message when a conflict sleep returns late past startSearch's budget", async () => {
    const { client, requests } = scripted(
      [
        {
          status: 409,
          body: { status: 'idempotency_key_in_progress', message: 'busy' },
          headers: { 'retry-after': '1' },
        },
      ],
      {},
      (clock) => ({
        random: () => 0,
        sleep: async (ms, signal) => {
          await clock.sleep(ms + 20_000, signal);
        },
      }),
    );
    const error = await client.startSearch('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect(error).toMatchObject({
      attempts: 1,
      cause: { name: 'APIError', statusCode: 409 },
    });
    expect((error as Error).message).toContain(
      'another request is still using the idempotency key',
    );
    expect((error as Error).message).toContain('6 minutes');
    expect(requests).toHaveLength(1);
  });

  it('keeps the 409 message when a conflict sleep returns late past waitTimeout', async () => {
    const { client, requests } = scripted(
      [
        {
          status: 409,
          body: { status: 'idempotency_key_in_progress', message: 'busy' },
          headers: { 'retry-after': '1' },
        },
      ],
      {},
      (clock) => ({
        random: () => 0,
        sleep: async (ms, signal) => {
          await clock.sleep(ms + 20_000, signal);
        },
      }),
    );
    const error = await client
      .performSearch('x', { waitTimeout: 5000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect(error).toMatchObject({
      attempts: 1,
      cause: { name: 'APIError', statusCode: 409 },
    });
    expect((error as Error).message).toContain(
      'another request is still using the idempotency key',
    );
    expect((error as Error).message).toContain('6 minutes');
    expect(requests).toHaveLength(1);
  });

  it('keeps the 409 message when a later retry attempt gets no response', async () => {
    const { client, requests } = scripted(
      [
        {
          status: 409,
          body: { status: 'idempotency_key_in_progress', message: 'busy' },
          headers: { 'retry-after': '1' },
        },
        { fault: 'reset' },
      ],
      { maxRetries: 0 },
    );
    const error = await client.startSearch('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect(error).toMatchObject({ attempts: 2 });
    expect((error as Error).message).toContain('after 2 attempts');
    expect((error as Error).message).toContain(
      'another request is still using the idempotency key',
    );
    expect((error as Error).message).toContain('6 minutes');
    expect(requests).toHaveLength(2);
  });

  it('rejects with the signal reason when cancelled during a conflict sleep', async () => {
    const controller = new AbortController();
    const { client, requests } = scripted(
      [
        {
          status: 409,
          body: { status: 'idempotency_key_in_progress', message: 'busy' },
          headers: { 'retry-after': '2' },
        },
      ],
      {},
      (clock) => ({
        random: () => 0,
        sleep: async (ms, signal) => {
          clock.at(1000, () => {
            controller.abort('stop');
          });
          await clock.sleep(ms, signal);
        },
      }),
    );
    await expect(client.startSearch('x', { signal: controller.signal })).rejects.toBe('stop');
    expect(requests).toHaveLength(1);
  });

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
    const error = await client
      .performSearch('x', { waitTimeout: 0 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(APITimeoutError);
    expect(error).toMatchObject({ attempts: 0 });
    expect((error as Error).message).toContain('No request was sent, POST /search.');
    expect((error as Error).message).not.toContain('last attempt sent');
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

  it('raises the 429 when its sleep returns late past the wait timeout', async () => {
    const { client, requests } = scripted(
      [
        {
          status: 429,
          body: { status: 'rate_limit_exceeded', message: 'slow down' },
          headers: { 'retry-after': '10' },
        },
      ],
      {},
      (clock) => ({
        random: () => 0.5,
        sleep: async (ms, signal) => {
          await clock.sleep(ms + 5, signal);
        },
      }),
    );
    await expect(client.performSearch('x', { waitTimeout: 10_502 })).rejects.toBeInstanceOf(
      RateLimitError,
    );
    expect(requests).toHaveLength(1);
  });

  it('draws no jitter for an attempt that ends the call', async () => {
    let draws = 0;
    const { client } = scripted(
      [{ status: 503, body: { status: 'service_unavailable', message: 'down' } }],
      { maxRetries: 0 },
      () => ({
        random: () => {
          draws += 1;
          return 0;
        },
      }),
    );
    await expect(client.getAccount()).rejects.toBeInstanceOf(APIError);
    expect(draws).toBe(0);
  });

  it('gives the first GET of waitForSearch the request timeout, not the wait timeout', async () => {
    const limits: number[] = [];
    const { client, requests } = scripted([{ body: RUNNING, delay: 8000 }], {}, () => ({
      onAttempt: (timeToHeaders) => {
        limits.push(timeToHeaders);
      },
    }));
    await expect(client.waitForSearch(SEARCH.id, { waitTimeout: 5000 })).rejects.toBeInstanceOf(
      SearchWaitTimeoutError,
    );
    expect(limits).toEqual([30_000]);
    expect(requests).toHaveLength(1);
  });

  it('gives startSearch no wait bound: a 429 within maxRetryWait is waited out past 20 minutes', async () => {
    const { client, clock } = scripted(
      [
        {
          status: 429,
          body: { status: 'rate_limit_exceeded' },
          headers: { 'retry-after': '1500' },
        },
        { body: RUNNING },
      ],
      { maxRetryWait: 3_600_000 },
    );
    await expect(client.startSearch('x')).resolves.toMatchObject({ status: 'running' });
    expect(clock.mono).toBeGreaterThanOrEqual(1_500_000);
  });

  it('draws no jitter for an attempt whose bound has already passed, and keeps its error as the cause', async () => {
    let draws = 0;
    const { client } = scripted(
      [
        {
          status: 409,
          body: { status: 'idempotency_key_in_progress', message: 'busy' },
          headers: { 'retry-after': '1' },
          delay: 16_000,
        },
      ],
      {},
      () => ({
        random: () => {
          draws += 1;
          return 0;
        },
      }),
    );
    const error = await client.startSearch('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect((error as SearchOutcomeUnknownError).cause).toMatchObject({
      name: 'APIError',
      statusCode: 409,
    });
    expect(draws).toBe(0);
  });

  it('sends one GET when waitForSearch has a zero wait timeout', async () => {
    const running = scripted([{ body: RUNNING }]);
    await expect(
      running.client.waitForSearch(SEARCH.id, { waitTimeout: 0 }),
    ).rejects.toBeInstanceOf(SearchWaitTimeoutError);
    expect(running.requests).toHaveLength(1);
    expect(running.clock.sleeps).toEqual([]);

    const complete = scripted([{ body: SEARCH }]);
    await expect(
      complete.client.waitForSearch(SEARCH.id, { waitTimeout: 0 }),
    ).resolves.toMatchObject({ id: SEARCH.id, isComplete: true });
    expect(complete.requests).toHaveLength(1);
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

  it('retries the confirming GET like any GET, within its own maxRetries', async () => {
    const lost = { status: 500, body: { status: 'internal_server', message: 'x' } };
    const gone = { status: 404, body: { status: 'not_found', message: 'gone' } };
    const retried = scripted(
      [lost, gone, { fault: 'reset' }, lost, { body: { ...SEARCH, deleted: true } }],
      { maxRetries: 2 },
    );
    await expect(retried.client.deleteSearch(SEARCH.id)).resolves.toMatchObject({
      replayed: false,
    });
    expect(retried.requests.map((request) => request.init?.method)).toEqual([
      'DELETE',
      'DELETE',
      'GET',
      'GET',
      'GET',
    ]);
    const spent = scripted([lost, gone, { fault: 'reset' }, { fault: 'reset' }, lost], {
      maxRetries: 1,
    });
    await expect(spent.client.deleteSearch(SEARCH.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(spent.requests.map((request) => request.init?.method)).toEqual([
      'DELETE',
      'DELETE',
      'GET',
      'GET',
    ]);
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

  it('makes every error of a poll of performSearch not retryable, and says the search exists', async () => {
    const broken = { status: 500, body: { status: 'internal_server', message: 'x' } };
    const perform = scripted([started, broken], { maxRetries: 0 });
    const error = await perform.client.performSearch(['a', 'b']).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServerError);
    expect(error).toMatchObject({ retryable: false, searchId: SEARCH.id });
    expect((error as ServerError).message).toMatch(
      /^x Search 9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba was created\. To keep waiting for it, call waitForSearch\("9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba"\); don't perform it again\. (?:Request IDs|No request ID|No response)/u,
    );
    const wait = scripted([broken], { maxRetries: 0 });
    const waited = await wait.client.waitForSearch(SEARCH.id).catch((caught: unknown) => caught);
    expect(waited).toMatchObject({ retryable: true });
    expect((waited as ServerError).message).not.toContain('was created');
    const gone = { status: 404, body: { status: 'not_found', message: 'gone' } };
    const missing = scripted([started, gone], { maxRetries: 0 });
    const notFound = await missing.client
      .performSearch(['a', 'b'])
      .catch((caught: unknown) => caught);
    expect(notFound).toBeInstanceOf(NotFoundError);
    expect(notFound).toMatchObject({ retryable: false, searchId: SEARCH.id });
    expect((notFound as NotFoundError).message).not.toContain('was created');
    const untyped = scripted([started, { status: 404, body: 'gone' }], { maxRetries: 0 });
    const plain = await untyped.client.performSearch(['a', 'b']).catch((caught: unknown) => caught);
    expect((plain as APIError).message).toContain('was created');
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
  it('refuses a waitTimeout that is NaN, infinite or negative before sending anything', async () => {
    for (const waitTimeout of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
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

describe('a retried delete', () => {
  const gone = { status: 404, body: { status: 'not_found', message: 'gone' } };
  const limited = {
    status: 429,
    body: { status: 'rate_limit_exceeded', message: 'slow' },
    headers: { 'retry-after': '1' },
  };

  it('confirms the deletion whichever order the failures came in', async () => {
    for (const failures of [
      [{ fault: 'reset' as const }, limited],
      [limited, { fault: 'reset' as const }],
    ]) {
      const { client, requests } = scripted([
        ...failures,
        gone,
        { body: { ...SEARCH, deleted: true } },
      ]);
      await expect(client.deleteSearch(SEARCH.id)).resolves.toMatchObject({ replayed: false });
      expect(requests.at(-1)?.init?.method).toBe('GET');
    }
  });
});

describe('a poll response after the POST', () => {
  it('takes replayed from the POST, never from a poll response', async () => {
    const notReplayed = scripted([
      { body: RUNNING, headers: { 'idempotent-replayed': 'false' } },
      { body: SEARCH, headers: { 'idempotent-replayed': 'true' } },
    ]);
    const search = await notReplayed.client.performSearch(['a', 'b']);
    expect(search.meta.replayed).toBe(false);

    const replayed = scripted([
      { body: RUNNING, headers: { 'idempotent-replayed': 'True' } },
      { body: SEARCH },
    ]);
    const replayedSearch = await replayed.client.performSearch(['a', 'b']);
    expect(replayedSearch.meta.replayed).toBe(true);
  });

  it('carries a 200 Retry-After on wait timeout and deleted errors', async () => {
    const timed = scripted([{ body: RUNNING, headers: { 'retry-after': '2' } }]);
    const timeout = await timed.client
      .waitForSearch(SEARCH.id, { waitTimeout: 0 })
      .catch((caught: unknown) => caught);
    expect(timeout).toBeInstanceOf(SearchWaitTimeoutError);
    expect(timeout).toMatchObject({ retryAfter: 2000 });

    const deleted = scripted([
      { body: { ...SEARCH, deleted: true, queries: null }, headers: { 'retry-after': '2' } },
    ]);
    const deletedError = await deleted.client
      .waitForSearch(SEARCH.id)
      .catch((caught: unknown) => caught);
    expect(deletedError).toBeInstanceOf(SearchDeletedError);
    expect(deletedError).toMatchObject({ retryAfter: 2000 });
  });
});

describe('the metadata of a wait that ran out of time', () => {
  const started = {
    status: 200,
    body: RUNNING,
    headers: { 'x-request-id': 'post-request', 'x-alsoasked-credits': '90' },
  };

  it('carries the POST’s when the bound ends the first gap', async () => {
    const { client } = scripted([started]);
    const error = await client
      .performSearch('x', { waitTimeout: 3000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchWaitTimeoutError);
    expect(error).toMatchObject({ requestId: 'post-request', credits: 90 });
  });

  it('carries nothing of an earlier poll when the last poll got no response', async () => {
    const poll = {
      status: 200,
      body: RUNNING,
      headers: { 'x-request-id': 'poll-request', 'x-alsoasked-credits': '80' },
    };
    const { client } = scripted([started, poll, { fault: 'reset' }], { maxRetries: 3 });
    const error = await client
      .performSearch('x', { waitTimeout: 16_000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchWaitTimeoutError);
    expect(error).not.toHaveProperty('requestId');
    expect(error).not.toHaveProperty('credits');
  });

  it('ends the wait at the bound even when the sleep returns early', async () => {
    const { client, requests } = scripted([started], {}, (clock) => ({
      sleep: async (ms, signal) => {
        await clock.sleep(Math.max(0, ms - 1), signal);
      },
    }));
    await expect(client.performSearch('x', { waitTimeout: 3000 })).rejects.toBeInstanceOf(
      SearchWaitTimeoutError,
    );
    expect(requests).toHaveLength(1);
  });
});

describe('cancellation reasons', () => {
  it('rejects with the signal’s own reason, before and during a call', async () => {
    const before = new AbortController();
    before.abort('stop');
    const { client } = scripted([{ fault: 'reset' }]);
    await expect(client.getAccount({ signal: before.signal })).rejects.toBe('stop');
    const controller = new AbortController();
    const during = scripted([
      {
        fault: 'reset',
        before: () => {
          controller.abort('stop');
        },
      },
    ]);
    await expect(during.client.getAccount({ signal: controller.signal })).rejects.toBe('stop');
  });
});

describe('search inputs from JavaScript', () => {
  it('refuses null, and startSearch ignores a waitTimeout', async () => {
    const { client, requests } = scripted([{ body: RUNNING }]);
    for (const name of ['language', 'region', 'depth', 'fresh', 'notifyWebhooks', 'coordinates']) {
      await expect(client.performSearch('x', { [name]: null } as never)).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
    }
    expect(requests).toHaveLength(0);
    await expect(client.startSearch('x', { waitTimeout: 0 } as never)).resolves.toMatchObject({
      id: SEARCH.id,
    });
  });

  it('validates iterateSearches arguments when it is called, not when it is first read', () => {
    const { client } = scripted([{ body: SEARCH }]);
    expect(() => client.iterateSearches({ count: 1.5 })).toThrow(InvalidArgumentError);
    for (const options of [{ page: null }, { count: null }] as never[]) {
      expect(() => client.iterateSearches(options)).toThrow(InvalidArgumentError);
    }
  });

  it('keeps searchInputs to the terms and options sent', async () => {
    const { client } = scripted([{ fault: 'reset' }], { maxRetries: 0 });
    const error = await client
      .performSearch('x', {
        language: 'en',
        coordinates: { latitude: 1, longitude: 2, altitude: 3 },
        idempotencyKey: 'key',
        waitTimeout: 5000,
        extra: 'not an option',
      } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchOutcomeUnknownError);
    expect((error as SearchOutcomeUnknownError).searchInputs).toEqual({
      terms: ['x'],
      options: { language: 'en', coordinates: { latitude: 1, longitude: 2 } },
    });
  });
});

describe('a signal that is null or not a signal', () => {
  it('is an argument error on every call, before anything is sent', async () => {
    const { client, requests } = scripted([{ body: RUNNING }]);
    for (const signal of [null, {}, 'x'] as never[]) {
      await expect(client.getAccount({ signal })).rejects.toBeInstanceOf(InvalidArgumentError);
      await expect(client.listSearches({ signal })).rejects.toBeInstanceOf(InvalidArgumentError);
      await expect(client.getSearch(SEARCH.id, { signal })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      await expect(client.deleteSearch(SEARCH.id, { signal })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      await expect(client.performSearch('x', { signal })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      await expect(client.startSearch('x', { signal })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      await expect(client.waitForSearch(SEARCH.id, { signal })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
      expect(() => client.iterateSearches({ signal })).toThrow(InvalidArgumentError);
    }
    expect(requests).toHaveLength(0);
  });
});

describe('a wait whose sleep overruns the bound', () => {
  it('still names the POST’s request ID in the error’s message', async () => {
    const { client } = scripted(
      [{ status: 200, body: RUNNING, headers: { 'x-request-id': 'post-request' } }],
      {},
      (clock) => ({
        sleep: async (ms, signal) => {
          await clock.sleep(ms + 5, signal);
        },
      }),
    );
    const error = await client
      .performSearch('x', { waitTimeout: 5001 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchWaitTimeoutError);
    expect((error as Error).message).toContain('post-request');
  });
});

describe('a wait that ends while a body is being read', () => {
  it('keeps the metadata of the response whose body it was reading', async () => {
    const poll = {
      status: 200,
      body: RUNNING,
      headers: { 'x-request-id': 'poll-1', 'x-alsoasked-credits': '70' },
      bodyDelay: 60_000,
    };
    const { client } = scripted([{ body: RUNNING }, poll]);
    const error = await client
      .performSearch('x', { waitTimeout: 8000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchWaitTimeoutError);
    expect(error).toMatchObject({ requestId: 'poll-1', credits: 70 });
  });
});
