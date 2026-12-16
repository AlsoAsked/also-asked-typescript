import { describe, expect, it } from 'vitest';
import { AlsoAskedClient, withSeams } from '../../src/client.ts';
import { ConfigurationError } from '../../src/index.ts';
import type { ClientConfig } from '../../src/internal/config.ts';
import { defaultsDump } from '../../src/internal/defaults.ts';
import { realSeams, type Seams } from '../../src/internal/seams.ts';
import {
  CONFORMANCE,
  CORPUS_PRESENT,
  CORPUS_SKIP_MESSAGE,
  type Json,
  parsePasses,
  parseTime,
  readJson,
} from '../conformance/corpus.ts';
import { InProcessFetch, VirtualClock } from '../conformance/inprocess.ts';
import {
  checkDistinctSteps,
  checkMeta,
  checkOutcome,
  resolveArg,
  runScenario,
  validateArguments,
} from '../conformance/runner.ts';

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
  it(
    CORPUS_PRESENT
      ? 'reads every resolved default and limit from the client config probe'
      : `reads every resolved default and limit from the client config probe: ${CORPUS_SKIP_MESSAGE}`,
    // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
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
    },
  );
});

interface ProbeRequest {
  readonly method?: string;
  readonly path?: string;
  readonly query?: Json;
  readonly body?: Json;
  readonly headers?: Json;
}

async function probeFailures(
  request: ProbeRequest,
  url: string,
  init: RequestInit,
  status = 204,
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
            ...request,
          },
          reply: { status },
        },
      ],
    },
    new VirtualClock(1_796_126_400, 0),
    '/v1.1',
    API_KEY,
  );
  await fake.fetch(`http://127.0.0.1/v1.1${url}`, init);
  return (fake.exchanges[0]?.failures ?? []) as string[];
}

describe('the conformance in-process request checks', () => {
  it('requires each required header once and reports a repeated one', async () => {
    const request = { headers: { required: { 'X-Any': '$any' } } };
    expect(await probeFailures(request, '/probe', { headers: { 'X-Any': 'one' } })).toEqual([]);
    expect(await probeFailures(request, '/probe', { headers: {} })).toEqual([
      'missing header X-Any',
    ]);
    expect(
      await probeFailures(request, '/probe', {
        headers: [
          ['X-Any', 'one'],
          ['X-Any', 'two'],
        ],
      }),
    ).toEqual(['header X-Any was sent 2 times, expected exactly once']);
  });

  it('checks exact header values, forbidden headers and exactlyOnce headers', async () => {
    expect(
      await probeFailures({ headers: { required: { 'X-Value': 'expected' } } }, '/probe', {
        headers: { 'X-Value': 'actual' },
      }),
    ).toEqual(['header X-Value actual != "expected"']);
    expect(
      await probeFailures({ headers: { forbidden: ['X-Bad'] } }, '/probe', {
        headers: { 'X-Bad': 'x' },
      }),
    ).toEqual(['forbidden header X-Bad']);
    expect(
      await probeFailures({ headers: { exactlyOnce: ['User-Agent'] } }, '/probe', { headers: {} }),
    ).toEqual(['header User-Agent was sent 0 times, expected exactly once']);
    expect(
      await probeFailures({ headers: { exactlyOnce: ['User-Agent'] } }, '/probe', {
        headers: [
          ['User-Agent', 'a'],
          ['user-agent', 'b'],
        ],
      }),
    ).toEqual(['header User-Agent was sent 2 times, expected exactly once']);
  });

  it('checks header patterns and media types', async () => {
    const pattern = { headers: { required: { 'X-Trace': { pattern: '^[0-9]+$' } } } };
    expect(await probeFailures(pattern, '/probe', { headers: { 'X-Trace': '123' } })).toEqual([]);
    expect(await probeFailures(pattern, '/probe', { headers: { 'X-Trace': 'abc' } })).toEqual([
      'header X-Trace abc !~ ^[0-9]+$',
    ]);
    const mediaType = {
      headers: { required: { 'Content-Type': { mediaType: 'application/json' } } },
    };
    expect(
      await probeFailures(mediaType, '/probe', {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
    ).toEqual([]);
    expect(
      await probeFailures(mediaType, '/probe', {
        headers: { 'Content-Type': 'text/plain' },
      }),
    ).toEqual(['header Content-Type text/plain mediaType application/json']);
  });

  it('checks the exact query and body', async () => {
    const query = await probeFailures({ query: { page: '2' } }, '/probe?page=1', {});
    expect(query).toHaveLength(1);
    expect(query[0]).toMatch(/^query /u);
    const repeated = await probeFailures({ query: { page: '1' } }, '/probe?page=1&page=1', {});
    expect(repeated).toHaveLength(1);
    expect(repeated[0]).toMatch(/^query /u);
    const body = await probeFailures(
      { method: 'POST', body: { json: { a: 1 } } },
      '/probe',
      { method: 'POST', body: '{"a":2}' },
      200,
    );
    expect(body).toHaveLength(1);
    expect(body[0]).toMatch(/^body /u);
    expect(
      await probeFailures(
        { method: 'POST' },
        '/probe',
        {
          method: 'POST',
          body: '{"a":1}',
        },
        200,
      ),
    ).toContain('unexpected body');
  });

  it('checks sameIdempotencyKeyAs against an earlier exchange', async () => {
    async function run(key: string): Promise<string[]> {
      const fake = new InProcessFetch(
        {
          client: { apiKey: '$sandboxKey' },
          exchanges: [
            {
              id: 'x1',
              request: {
                method: 'POST',
                path: '/probe',
                query: {},
                body: null,
                headers: { required: { 'Idempotency-Key': '$any' } },
              },
              reply: { status: 204 },
            },
            {
              id: 'x2',
              request: {
                method: 'POST',
                path: '/probe',
                query: {},
                body: null,
                headers: { required: { 'Idempotency-Key': '$any' } },
                sameIdempotencyKeyAs: 'x1',
              },
              reply: { status: 204 },
            },
          ],
        },
        new VirtualClock(1_796_126_400, 0),
        '/v1.1',
        API_KEY,
      );
      await fake.fetch('http://127.0.0.1/v1.1/probe', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key-a' },
      });
      await fake.fetch('http://127.0.0.1/v1.1/probe', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
      });
      return (fake.exchanges[1]?.failures ?? []) as string[];
    }
    expect(await run('key-a')).toEqual([]);
    expect(await run('key-b')).toEqual(["Idempotency-Key differs from exchange x1's"]);
  });
});

describe('the conformance harness validation', () => {
  it('parses the scenario passes and refuses an empty or unknown value', () => {
    expect(parsePasses(undefined)).toEqual(['in-process', 'socket']);
    expect(parsePasses('in-process')).toEqual(['in-process']);
    expect(parsePasses('socket,wire')).toEqual(['socket', 'wire']);
    for (const value of ['', 'inprocess', 'in-process,', ' in-process']) {
      expect(() => parsePasses(value)).toThrow('ALSOASKED_PASSES');
    }
  });

  it('resolves argument bindings to a step value, error or meta and fails a missing one', () => {
    const error = Object.assign(new Error('unknown outcome'), { idempotencyKey: 'bound-key' });
    const steps = {
      s1: error,
      s2: { id: 'search-id', meta: { requestId: 'req_1' } },
    };
    expect(resolveArg({ $ref: 's1.error.idempotencyKey' }, steps)).toBe('bound-key');
    expect(resolveArg({ $ref: 's2.meta.requestId' }, steps)).toBe('req_1');
    expect(resolveArg({ $ref: 's2.value.id' }, steps)).toBe('search-id');
    expect(resolveArg({ nested: [{ $ref: 's1.error.idempotencyKey' }] }, steps)).toEqual({
      nested: ['bound-key'],
    });
    for (const ref of [
      's1.idempotencyKey',
      's1.error.missing',
      's2.meta.missing',
      's2.value.missing',
      'missing.error.field',
    ]) {
      expect(() => resolveArg({ $ref: ref }, steps)).toThrow(
        `binding ${ref} names a value no step produced`,
      );
    }
  });

  it('rejects unknown meta expectation keys and invalid meta present or absent names', () => {
    const actual = { meta: { requestId: 'req_1', replayed: false } };
    expect(
      checkMeta('s1', actual, {
        requestId: 'req_1',
        replayed: false,
        present: ['requestId'],
        absent: ['idempotencyKey'],
      }),
    ).toEqual([]);
    expect(checkMeta('s1', actual, { requestid: '$absent' })).toEqual([
      's1: unknown meta expectation key requestid',
    ]);
    expect(checkMeta('s1', actual, { absent: ['bogus'] })).toEqual([
      's1: meta.absent names unknown field bogus',
    ]);
    expect(checkMeta('s1', actual, { absent: ['replayed'] })).toEqual([
      's1: meta.absent names unknown field replayed',
    ]);
  });

  it('rejects an unknown outcome or error expectation key', () => {
    expect(checkOutcome('s1', { id: 'a' }, { value: { id: 'a' } }, [], {})).toEqual([]);
    expect(checkOutcome('s1', { id: 'a' }, { bogus: true }, [], {})).toEqual([
      's1: unknown expectation key bogus',
    ]);
    expect(
      checkOutcome(
        's1',
        new ConfigurationError('bad'),
        { error: { class: 'ConfigurationError', retryabel: true } },
        [],
        {},
      ),
    ).toEqual(['s1: unknown error expectation key retryabel']);
  });
});

describe('the conformance step timing', () => {
  function timingScenario(steps: Json[], exchanges: Json[], expectValue: Json): Json {
    return {
      id: 'synthetic/timing',
      client: { apiKey: '$sandboxKey', options: { baseUrl: '$mockBaseUrl' } },
      clock: { start: '2026-12-01T12:00:00Z', serverOffset: 0 },
      steps,
      exchanges,
      expect: expectValue,
    };
  }

  const accountExchange = (id: string, windowValue: readonly number[], delayHeaders = 0): Json => ({
    id,
    request: {
      method: 'GET',
      path: '/account',
      query: {},
      body: null,
      headers: { required: { Accept: 'application/json' } },
      window: windowValue,
    },
    reply: {
      status: 200,
      body: { json: { id: 'acct' } },
      ...(delayHeaders > 0 ? { delayHeaders } : {}),
    },
  });

  it('starts a call step at its at time and allows an at after the previous step ends', async () => {
    const result = await runScenario('synthetic/call-at', undefined, {
      pass: 'in-process',
      scenario: timingScenario(
        [{ id: 's1', call: 'op.getAccount', at: 1 }],
        [accountExchange('x1', [1, 1.01])],
        { steps: { s1: { value: { id: 'acct' } } }, elapsed: { min: 1, max: 1 } },
      ),
    });
    expect(result).toMatchObject({ status: 'passed' });
  });

  it('fails a call step whose at is before the previous step ended', async () => {
    const result = await runScenario('synthetic/call-at-past', undefined, {
      pass: 'in-process',
      scenario: timingScenario(
        [
          { id: 's1', call: 'op.getAccount' },
          { id: 's2', call: 'op.getAccount', at: 0 },
        ],
        // The delay advances the virtual clock by one second before the first step ends.
        [
          {
            ...accountExchange('x1', [0, 0.01]),
            reply: { status: 200, body: { json: { id: 'acct' } }, delayHeaders: 1 },
          },
        ],
        { steps: { s1: { value: { id: 'acct' } } } },
      ),
    });
    expect(result.status).toBe('failed');
    expect(result.reason).toContain('before the previous step ended');
  });

  it('fails a cancel whose at is before its target step started', async () => {
    const result = await runScenario('synthetic/cancel-at-past', undefined, {
      pass: 'in-process',
      scenario: timingScenario(
        [
          { id: 's1', call: 'op.getAccount', at: 5 },
          { id: 'c1', cancel: 's1', at: 1 },
        ],
        [accountExchange('x1', [5, 5.01])],
        { steps: { s1: { value: { id: 'acct' } } } },
      ),
    });
    expect(result.status).toBe('failed');
    expect(result.reason).toContain('is before its target s1 started');
  });
});
