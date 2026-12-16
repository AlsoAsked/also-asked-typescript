import { describe, expect, it } from 'vitest';
import { InvalidArgumentError, RateLimitError } from '../../src/index.ts';
import { ACCOUNT, RUNNING, SEARCH, scripted } from './support.ts';

type Call = (
  client: ReturnType<typeof scripted>['client'],
  options: Record<string, unknown>,
) => unknown;

const CALLS: readonly Call[] = [
  (client, options) => client.getAccount(options),
  (client, options) => client.listSearches(options),
  (client, options) => client.getSearch(SEARCH.id, options),
  (client, options) => client.deleteSearch(SEARCH.id, options),
  (client, options) => client.waitForSearch(SEARCH.id, options),
  (client, options) => client.iterateSearches(options),
  (client, options) => client.performSearch('x', options),
  (client, options) => client.startSearch('x', options),
];

const INVALID_CASES: readonly (readonly [Record<string, unknown>, string])[] = [
  [{ requestTimeout: 0 }, 'requestTimeout'],
  [{ requestTimeout: -1 }, 'requestTimeout'],
  [{ requestTimeout: Number.NaN }, 'requestTimeout'],
  [{ requestTimeout: Number.POSITIVE_INFINITY }, 'requestTimeout'],
  [{ maxRetries: -1 }, 'maxRetries'],
  [{ maxRetries: Number.NaN }, 'maxRetries'],
  [{ maxRetries: Number.POSITIVE_INFINITY }, 'maxRetries'],
  [{ maxRetries: 1.5 }, 'maxRetries'],
  [{ maxRetryWait: -1 }, 'maxRetryWait'],
  [{ maxRetryWait: Number.NaN }, 'maxRetryWait'],
  [{ maxRetryWait: Number.POSITIVE_INFINITY }, 'maxRetryWait'],
];

describe('per-call limit overrides', () => {
  it('rejects invalid overrides on every method and sends nothing', async () => {
    for (const [options, argument] of INVALID_CASES) {
      for (const call of CALLS) {
        const { client, requests } = scripted([{ body: ACCOUNT }]);
        let caught: unknown;
        try {
          await call(client, options);
        } catch (error) {
          caught = error;
        }
        expect(caught, `${argument} on ${call.toString()}`).toBeInstanceOf(InvalidArgumentError);
        expect((caught as InvalidArgumentError).argument).toBe(argument);
        expect(requests).toHaveLength(0);
      }
    }
  });

  it('overrides maxRetries, maxRetryWait and requestTimeout for the call', async () => {
    const retry = scripted([{ status: 503, body: 'down' }, { body: ACCOUNT }], { maxRetries: 5 });
    await expect(retry.client.getAccount({ maxRetries: 0 })).rejects.toThrow();
    expect(retry.requests).toHaveLength(1);

    const limited = scripted(
      [
        {
          status: 429,
          body: { status: 'rate_limit_exceeded', message: 'slow down' },
          headers: { 'retry-after': '5' },
        },
        { body: ACCOUNT },
      ],
      { maxRetryWait: 60_000 },
    );
    await expect(limited.client.getAccount({ maxRetryWait: 1000 })).rejects.toBeInstanceOf(
      RateLimitError,
    );
    expect(limited.requests).toHaveLength(1);

    const timeouts: number[] = [];
    const timed = scripted([{ body: ACCOUNT }], { requestTimeout: 5000 }, () => ({
      onAttempt: (timeout) => timeouts.push(timeout),
    }));
    await timed.client.getAccount({ requestTimeout: 1234 });
    expect(timeouts).toEqual([1234]);
  });

  it('applies overrides to polls and every iterator page', async () => {
    const timeouts: number[] = [];
    const searched = scripted([{ body: RUNNING }, { body: SEARCH }], {}, () => ({
      onAttempt: (timeout) => timeouts.push(timeout),
    }));
    expect(await searched.client.performSearch('x', { requestTimeout: 500 })).toMatchObject({
      id: SEARCH.id,
      isComplete: true,
    });
    expect(timeouts).toEqual([500, 500]);

    const pages: number[] = [];
    const walked = scripted(
      [
        { body: { results: [{ id: 'a' }], total: 2, page: 1 } },
        { body: { results: [{ id: 'b' }], total: 2, page: 2 } },
        { body: { results: [], total: 2, page: 3 } },
      ],
      {},
      () => ({ onAttempt: (timeout) => pages.push(timeout) }),
    );
    const ids: string[] = [];
    for await (const item of walked.client.iterateSearches({
      page: 1,
      count: 1,
      requestTimeout: 4321,
    })) {
      ids.push(item.id);
    }
    expect(ids).toEqual(['a', 'b']);
    expect(pages).toEqual([4321, 4321, 4321]);
  });
});
