import { describe, expect, it } from 'vitest';
import { AlsoAskedClient, withSeams } from '../../src/client.ts';
import type { ClientConfig } from '../../src/internal/config.ts';
import { defaultsDump } from '../../src/internal/defaults.ts';
import { realSeams, type Seams } from '../../src/internal/seams.ts';
import { CONFORMANCE, type Json, parseTime, readJson } from '../conformance/corpus.ts';
import { InProcessFetch, VirtualClock } from '../conformance/inprocess.ts';
import { checkDistinctSteps, validateArguments } from '../conformance/runner.ts';

const API_KEY = 'aa-sandbox-conformance0000000000000000000000000000';
const UUID = '2b5d3c1e-8f4a-4c6b-9d2e-1a3f5b7c9d0e';

async function headerFailures(
  required: Readonly<Record<string, Json>>,
  headers: Readonly<Record<string, string>>,
  steps?: Readonly<Record<string, unknown>>,
): Promise<string[]> {
  const fake = new InProcessFetch(
    {
      client: { apiKey: '$sandboxKey' },
      exchanges: [
        {
          id: 'x1',
          request: {
            method: 'GET',
            path: '/probe',
            query: {},
            body: null,
            headers: { required },
          },
          reply: { status: 204 },
        },
      ],
    },
    new VirtualClock(1_796_126_400, 0),
    '/v1.1',
    API_KEY,
  );
  if (steps !== undefined) {
    fake.setSteps(steps);
  }
  await fake.fetch('http://127.0.0.1/v1.1/probe', { method: 'GET', headers });
  return (fake.exchanges[0]?.failures ?? []) as string[];
}

describe('the conformance in-process header checks', () => {
  it('requires a placeholder header to be present', async () => {
    const required = {
      'X-Api-Key': '$apiKey',
      'X-Any': '$any',
      'X-Trace': '$uuid4',
    };
    expect(
      await headerFailures(required, {
        'X-Api-Key': API_KEY,
        'X-Any': 'anything',
        'X-Trace': UUID,
      }),
    ).toEqual([]);
    expect(await headerFailures({ 'X-Any': '$any' }, {})).toEqual(['missing header X-Any']);
    expect(await headerFailures({ 'X-Api-Key': '$apiKey' }, {})).toEqual([
      'missing header X-Api-Key',
    ]);
    expect(await headerFailures({ 'X-Trace': '$uuid4' }, {})).toEqual(['missing header X-Trace']);
  });

  it('rejects an unknown placeholder even when the header is present', async () => {
    expect(await headerFailures({ 'X-Weird': '$bogus' }, { 'X-Weird': 'value' })).toEqual([
      'header X-Weird has unknown placeholder $bogus',
    ]);
  });

  it('resolves a header binding from an earlier step outcome or meta and compares it', async () => {
    const steps = {
      s1: Object.assign(new Error('unknown outcome'), { idempotencyKey: 'bound-key' }),
      s2: { meta: { requestId: 'req_1' } },
    };
    expect(
      await headerFailures(
        {
          'Idempotency-Key': { $ref: 's1.error.idempotencyKey' },
          'X-Request-Id': { $ref: 's2.meta.requestId' },
        },
        { 'Idempotency-Key': 'bound-key', 'X-Request-Id': 'req_1' },
        steps,
      ),
    ).toEqual([]);
    expect(
      await headerFailures(
        { 'Idempotency-Key': { $ref: 's1.error.idempotencyKey' } },
        { 'Idempotency-Key': 'wrong-key' },
        steps,
      ),
    ).toEqual(['header Idempotency-Key wrong-key != the value of s1.error.idempotencyKey']);
    expect(
      await headerFailures(
        { 'Idempotency-Key': { $ref: 's1.error.missing' } },
        { 'Idempotency-Key': 'bound-key' },
        steps,
      ),
    ).toEqual(['header Idempotency-Key binding s1.error.missing names a value no step produced']);
  });
});

describe('the conformance virtual clock', () => {
  it('omits sleep overrun when a sleep ends at a wait or deadline bound', async () => {
    const clock = new VirtualClock(1_796_126_400, 0, 20);
    clock.watchBounds([
      {
        id: 's1',
        call: 'op.performSearch',
        args: {
          waitTimeout: { seconds: 5 },
          deadline: { seconds: 10 },
        },
      },
    ]);
    await clock.sleep(5000, undefined);
    expect(clock.mono).toBe(5000);
    await clock.sleep(5000, undefined);
    expect(clock.mono).toBe(10_000);
    await clock.sleep(1000, undefined);
    expect(clock.mono).toBe(31_000);
  });
});

describe('the conformance in-process Date synthesis', () => {
  it('uses the last earlier window start for a reply without a window', async () => {
    const start = '2026-12-01T12:00:00Z';
    const startSeconds = parseTime(start);
    const clock = new VirtualClock(startSeconds, 5);
    const fake = new InProcessFetch(
      {
        clock: { start, serverOffset: 5 },
        exchanges: [
          {
            id: 'x1',
            request: { method: 'GET', path: '/first', query: {}, body: null },
            reply: { status: 200, body: { text: '{}' } },
          },
          {
            id: 'x2',
            request: {
              method: 'GET',
              path: '/second',
              query: {},
              body: null,
              window: [10, 11],
            },
            reply: { status: 200, body: { text: '{}' } },
          },
          {
            id: 'x3',
            request: { method: 'GET', path: '/third', query: {}, body: null },
            reply: { status: 200, body: { text: '{}' } },
          },
        ],
      },
      clock,
      '/v1.1',
      API_KEY,
    );
    clock.advance(3000, undefined);
    const first = await fake.fetch('http://127.0.0.1/v1.1/first', { method: 'GET' });
    expect(first.headers.get('date')).toBe(new Date((startSeconds + 5) * 1000).toUTCString());
    clock.advance(7000, undefined);
    const second = await fake.fetch('http://127.0.0.1/v1.1/second', { method: 'GET' });
    expect(second.headers.get('date')).toBe(new Date((startSeconds + 5 + 10) * 1000).toUTCString());
    clock.advance(20_000, undefined);
    const third = await fake.fetch('http://127.0.0.1/v1.1/third', { method: 'GET' });
    expect(third.headers.get('date')).toBe(new Date((startSeconds + 5 + 10) * 1000).toUTCString());
    expect(fake.exchanges.flatMap((exchange) => exchange.failures ?? [])).toEqual([]);
  });
});

describe('the conformance distinctSteps check', () => {
  it('fails equal values and passes distinct UUIDs', () => {
    expect(
      checkDistinctSteps(['s1', 's2'], {
        s1: UUID,
        s2: UUID,
      }),
    ).toEqual(['distinctSteps: steps s1 and s2 returned the same value']);
    expect(
      checkDistinctSteps(['s1', 's2'], {
        s1: UUID,
        s2: '6e8f0a2b-4c6d-4e8f-a0b2-c4d6e8f0a2b4',
      }),
    ).toEqual([]);
    expect(checkDistinctSteps(['s1', 's2'], { s1: UUID, s2: new Error('failed') })).toEqual([
      'distinctSteps: step s2 returned no value',
    ]);
    expect(checkDistinctSteps(['s1', 's2'], { s1: UUID })).toEqual([
      'distinctSteps: step s2 returned no value',
    ]);
  });
});

describe('the conformance argument checks', () => {
  it('accepts a concept args and rejects an unknown name', () => {
    expect(() =>
      validateArguments('op.performSearch', {
        terms: ['when to plant broad beans'],
        language: 'en',
        waitTimeout: { seconds: 4 },
      }),
    ).not.toThrow();
    expect(() => validateArguments('op.performSearch', { terms: ['a'], bogus: true })).toThrow(
      'unknown argument bogus for op.performSearch',
    );
    expect(() => validateArguments('op.getAccount', { searchId: 'abc' })).toThrow(
      'unknown argument searchId for op.getAccount',
    );
  });
});

describe('the conformance defaults dump', () => {
  it('reads every resolved default and limit from the client config probe', () => {
    const scenario = readJson(
      `${CONFORMANCE}/scenarios/expanded/requests/defaults-dump.json`,
    ) as Json;
    const expected: Json = scenario.expect.construct.value.defaults;
    let observed: ClientConfig | undefined;
    withSeams(
      {
        ...realSeams(),
        observeConfig: (config) => {
          observed = config;
        },
      },
      () => new AlsoAskedClient(API_KEY),
    );
    expect(observed).toBeDefined();
    expect(defaultsDump(observed as ClientConfig, realSeams())).toEqual(expected);

    const seams: Seams = {
      ...realSeams(),
      bodyInactivityLimit: 1234,
      observeConfig: (config) => {
        observed = config;
      },
    };
    withSeams(
      seams,
      () =>
        new AlsoAskedClient(API_KEY, {
          requestTimeout: 5000,
          maxRetries: 4,
          maxRetryWait: 10_000,
        }),
    );
    const custom = defaultsDump(observed as ClientConfig, seams);
    expect(custom['requestTimeout']).toEqual({
      synchronousPerformSearchPost: 5,
      other: 5,
    });
    expect(custom['bodyInactivityLimit']).toBe(1.234);
    expect(custom['maxRetries']).toBe(4);
    expect(custom['maxRetryWait']).toBe(10);
    expect(custom['iterateSearchesCount']).toBe(100);
  });
});
