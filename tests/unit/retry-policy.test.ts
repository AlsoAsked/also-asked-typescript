import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Bound, backoff, boundedDelay, classify } from '../../src/internal/policy.ts';
import { parseRetryAfter, Reply } from '../../src/internal/reply.ts';

function reply(headers: [string, string][]): Reply {
  return new Reply(429, headers, new Uint8Array(0), 0);
}

describe('retry policy', () => {
  it('keeps the backoff between half and the whole of its cap', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        (retry, draw) => {
          const delay = backoff(retry, draw);
          expect(delay).toBeGreaterThanOrEqual(500);
          expect(delay).toBeLessThanOrEqual(8000);
        },
      ),
    );
  });

  it('never retries a 525, 526, 6xx or 4xx other than 429 and 409', () => {
    for (const status of [400, 401, 402, 403, 404, 422, 525, 526, 600, 699]) {
      const action = classify(
        {
          status,
          typedStatus: null,
          isPost: true,
          poll: false,
          retryAfter: null,
          retryNumber: 1,
          conflictAttempt: 1,
          maxRetryWait: 60_000,
        },
        () => 0,
      );
      expect(action.kind).toBe('raise');
    }
  });

  it('retries 5xx only from 500 through 599', () => {
    const action = (status: number) =>
      classify(
        {
          status,
          typedStatus: null,
          isPost: false,
          poll: false,
          retryAfter: null,
          retryNumber: 1,
          conflictAttempt: 1,
          maxRetryWait: 60_000,
        },
        () => 0,
      ).kind;
    expect(action(599)).toBe('retry');
    expect(action(600)).toBe('raise');
  });

  it('waits out a 409 only when its status is idempotency_key_in_progress', () => {
    const classifyConflict = (typedStatus: string | null) =>
      classify(
        {
          status: 409,
          typedStatus,
          isPost: true,
          poll: false,
          retryAfter: null,
          retryNumber: 1,
          conflictAttempt: 1,
          maxRetryWait: 60_000,
        },
        () => 0,
      );
    expect(classifyConflict('idempotency_key_in_progress')).toMatchObject({
      kind: 'retry',
      ambiguous: true,
      conflict: true,
    });
    // An HTML body or JSON without a status has no type; another status is not the conflict either.
    expect(classifyConflict(null)).toEqual({ kind: 'raise' });
    expect(classifyConflict('conflict')).toEqual({ kind: 'raise' });
  });

  it('treats a typed internal_server 500 on a POST as not ambiguous', () => {
    const action = classify(
      {
        status: 500,
        typedStatus: 'internal_server',
        isPost: true,
        poll: false,
        retryAfter: null,
        retryNumber: 1,
        conflictAttempt: 1,
        maxRetryWait: 60_000,
      },
      () => 0,
    );
    expect(action).toMatchObject({ kind: 'retry', ambiguous: false });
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
});
