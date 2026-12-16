import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Bound, backoff, boundedDelay, classify } from '../../src/internal/policy.ts';
import { parseRetryAfter, Reply } from '../../src/internal/reply.ts';

function reply(headers: [string, string][]): Reply {
  return new Reply(429, headers, new Uint8Array(0), 0);
}

describe('retry policy', () => {
  it('keeps the backoff between half and the whole of its per-retry cap', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        (retry, draw) => {
          const cap = Math.min(8000, 1000 * 2 ** (retry - 1));
          const delay = backoff(retry, draw);
          expect(delay).toBeGreaterThanOrEqual(cap * 0.5);
          expect(delay).toBeLessThanOrEqual(cap);
        },
      ),
      { seed: 20_261_215, numRuns: 200 },
    );
    for (const [retry, cap] of [
      [1, 1000],
      [2, 2000],
      [3, 4000],
      [4, 8000],
      [30, 8000],
    ] as const) {
      expect(backoff(retry, 0)).toBe(cap * 0.5);
      expect(backoff(retry, 0.5)).toBe(cap * 0.75);
      expect(backoff(retry, 0.999_999)).toBeGreaterThan(cap * 0.999);
      expect(backoff(retry, 0.999_999)).toBeLessThanOrEqual(cap);
    }
  });

  it('classifies each status by kind and ambiguity', () => {
    const classifyStatus = (
      status: number,
      overrides: Partial<{
        typedStatus: string | null;
        isPost: boolean;
        poll: boolean;
        retryAfter: number | null;
        retryNumber: number;
        conflictAttempt: number;
        maxRetryWait: number;
      }> = {},
    ) =>
      classify(
        {
          status,
          typedStatus: null,
          isPost: true,
          poll: false,
          retryAfter: null,
          retryNumber: 1,
          conflictAttempt: 1,
          maxRetryWait: 60_000,
          ...overrides,
        },
        () => 0,
      );
    const cases: readonly [number, Parameters<typeof classifyStatus>[1], unknown][] = [
      [204, {}, { kind: 'done' }],
      [299, {}, { kind: 'done' }],
      [301, {}, { kind: 'raise' }],
      [399, {}, { kind: 'raise' }],
      [400, {}, { kind: 'raise' }],
      [401, {}, { kind: 'raise' }],
      [402, {}, { kind: 'raise' }],
      [403, {}, { kind: 'raise' }],
      [404, {}, { kind: 'raise' }],
      [422, {}, { kind: 'raise' }],
      [499, {}, { kind: 'raise' }],
      [
        409,
        { typedStatus: 'idempotency_key_in_progress' },
        { kind: 'retry', ambiguous: true, conflict: true, rateLimited: false },
      ],
      [409, { typedStatus: 'idempotency_key_in_progress', isPost: false }, { kind: 'raise' }],
      [409, { typedStatus: null }, { kind: 'raise' }],
      [409, { typedStatus: 'conflict' }, { kind: 'raise' }],
      [429, {}, { kind: 'retry', ambiguous: false, conflict: false, rateLimited: true }],
      [429, { poll: true, retryAfter: null }, { kind: 'retry', rateLimited: true }],
      [
        429,
        { poll: true, retryAfter: 120_000, maxRetryWait: 60_000 },
        { kind: 'retry', rateLimited: true },
      ],
      [429, { retryAfter: 60_001, maxRetryWait: 60_000 }, { kind: 'raise' }],
      [500, {}, { kind: 'retry', ambiguous: true }],
      [500, { typedStatus: 'internal_server' }, { kind: 'retry', ambiguous: false }],
      [500, { isPost: false }, { kind: 'retry', ambiguous: false }],
      [524, {}, { kind: 'retry', ambiguous: true }],
      [525, {}, { kind: 'raise' }],
      [526, {}, { kind: 'raise' }],
      [598, {}, { kind: 'retry' }],
      [599, {}, { kind: 'retry' }],
      [600, {}, { kind: 'raise' }],
      [699, {}, { kind: 'raise' }],
    ];
    for (const [status, overrides, expected] of cases) {
      expect(
        classifyStatus(status, overrides),
        `${status} ${JSON.stringify(overrides)}`,
      ).toMatchObject(expected as Record<string, unknown>);
    }
  });

  it('cuts a sleep at the earliest bound', () => {
    let now = 0;
    const bound = new Bound(1000, () => now);
    now = 400;
    expect(boundedDelay(5000, [bound, null])).toEqual({ sleep: 600, cut: true });
    expect(boundedDelay(100, [bound])).toEqual({ sleep: 100, cut: false });
  });
});

describe('Retry-After', () => {
  it('reads whole seconds', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), (seconds) => {
        expect(parseRetryAfter(reply([['Retry-After', String(seconds)]]), 0)).toBe(seconds * 1000);
      }),
      { seed: 20_261_215, numRuns: 200 },
    );
  });

  it('rejects anything that is neither seconds nor an HTTP date', () => {
    for (const value of [
      '1.5',
      '-1',
      '1e3',
      'soon',
      '2026-12-01T12:00:00Z',
      'Tuesday, 01-Dec-26 12:00:01 GMT',
      '5.0',
      '1_000',
      ' 5',
      '5 ',
      '',
    ]) {
      expect(parseRetryAfter(reply([['Retry-After', value]]), 0)).toBeNull();
    }
  });

  it('measures an HTTP date against the response Date', () => {
    const headers: [string, string][] = [
      ['Date', 'Tue, 01 Dec 2026 12:00:00 GMT'],
      ['Retry-After', 'Tue, 01 Dec 2026 12:00:07 GMT'],
    ];
    expect(parseRetryAfter(reply(headers), 0)).toBe(7000);
  });

  it('measures against the local clock when the Date header is not a valid IMF-fixdate', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    for (const date of [
      'not a date',
      'Tuesday, 01-Dec-26 12:00:00 GMT',
      '2026-12-01T12:00:00Z',
      'Wed, 01 Dec 2026 12:00:00 GMT',
      'Tue, 01 Dec 2026 12:00:00 GMT, Tue, 01 Dec 2026 12:00:00 GMT',
    ]) {
      const headers: [string, string][] = [
        ['Date', date],
        ['Retry-After', 'Tue, 01 Dec 2026 12:00:07 GMT'],
      ];
      expect(parseRetryAfter(reply(headers), now)).toBe(7000);
    }
  });

  it('refuses an IMF-fixdate whose weekday or date is wrong, and lenient numbers', () => {
    for (const value of [
      'Wed, 01 Dec 2026 12:00:07 GMT',
      'Tue, 31 Feb 2026 12:00:00 GMT',
      '+30',
      '0x1e',
      '1e1',
      '3_0',
      '5, 5',
    ]) {
      expect(parseRetryAfter(reply([['Retry-After', value]]), 0)).toBeNull();
    }
  });

  it('clamps every delay to 365 days, whatever its length or form', () => {
    const year = 31_536_000_000;
    for (const value of ['9'.repeat(400), '31536001', `${'0'.repeat(30)}31536001`]) {
      expect(parseRetryAfter(reply([['Retry-After', value]]), 0)).toBe(year);
    }
    expect(parseRetryAfter(reply([['Retry-After', `${'0'.repeat(30)}7`]]), 0)).toBe(7000);
    const headers: [string, string][] = [
      ['Date', 'Tue, 01 Dec 2026 12:00:00 GMT'],
      ['Retry-After', 'Fri, 31 Dec 9999 23:59:59 GMT'],
    ];
    expect(parseRetryAfter(reply(headers), 0)).toBe(year);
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

  it('clamps an HTTP date earlier than the response Date to zero', () => {
    const headers: [string, string][] = [
      ['Date', 'Tue, 01 Dec 2026 12:00:07 GMT'],
      ['Retry-After', 'Tue, 01 Dec 2026 12:00:00 GMT'],
    ];
    expect(parseRetryAfter(reply(headers), 0)).toBe(0);
  });

  it('reads a leap-day HTTP date and rejects a non-existent one', () => {
    const leap: [string, string][] = [
      ['Date', 'Tue, 29 Feb 2028 12:00:00 GMT'],
      ['Retry-After', 'Tue, 29 Feb 2028 12:00:07 GMT'],
    ];
    expect(parseRetryAfter(reply(leap), 0)).toBe(7000);
    for (const value of [
      'Wed, 29 Feb 2028 12:00:00 GMT',
      'Tue, 29 Feb 2026 12:00:00 GMT',
      'tue, 01 Dec 2026 12:00:07 GMT',
      'Tue, 01 dec 2026 12:00:07 GMT',
      'Tue, 01 Dec 2026 24:00:00 GMT',
    ]) {
      expect(parseRetryAfter(reply([['Retry-After', value]]), 0)).toBeNull();
    }
  });
});
