import { inspect } from 'node:util';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIError,
  ConfigurationError,
  isAlsoAskedError,
  RateLimitError,
  WebhookVerificationError,
} from '../../src/index.ts';
import { Bound, backoff, boundedDelay, classify } from '../../src/internal/policy.ts';
import { parseRetryAfter, Reply } from '../../src/internal/reply.ts';
import { webhookClock } from '../../src/internal/webhook-clock.ts';
import { sampleWebhookBody, signWebhookForTesting } from '../../src/testing.ts';
import { verifyWebhook } from '../../src/webhooks.ts';

const KEY =
  'a4eada62142bd9a915beed71244e83bb7651c34e0d1d29f30c40ed07480134d41b3844904db156b903ec130d1cb0a5cf';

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

  it('never retries a 525, 526 or 4xx other than 429 and 409', () => {
    for (const status of [400, 401, 402, 403, 404, 422, 525, 526]) {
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
});

describe('webhook verification', () => {
  it('verifies a signed body and rejects a tampered one', async () => {
    const now = 1_796_126_400;
    webhookClock.now = () => now;
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, KEY, new Date(now * 1000));
    const event = await verifyWebhook(body, headers, KEY);
    expect(event.search.isComplete).toBe(true);
    const tampered = body.slice();
    tampered[10] = (tampered[10] ?? 0) + 1;
    await expect(verifyWebhook(tampered, headers, KEY)).rejects.toMatchObject({
      reason: 'signature_mismatch',
    });
    webhookClock.now = () => Date.now() / 1000;
  });

  it('accepts any header-name casing', async () => {
    const now = 1_796_126_400;
    webhookClock.now = () => now;
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, KEY, new Date(now * 1000));
    const mixed = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name.replace(
          /(^|-)([a-z])/gu,
          (_m, dash: string, letter: string) => dash + letter.toUpperCase(),
        ),
        value,
      ]),
    );
    await expect(verifyWebhook(body, mixed, KEY)).resolves.toBeDefined();
    webhookClock.now = () => Date.now() / 1000;
  });

  it('never accepts a body it was not signed with', async () => {
    const now = 1_796_126_400;
    webhookClock.now = () => now;
    const headers = await signWebhookForTesting(sampleWebhookBody(), KEY, new Date(now * 1000));
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: 64 }), async (other) => {
        await expect(verifyWebhook(other, headers, KEY)).rejects.toBeInstanceOf(
          WebhookVerificationError,
        );
      }),
      { numRuns: 25 },
    );
    webhookClock.now = () => Date.now() / 1000;
  });

  it('refuses a parsed body with the framework fix in its message', async () => {
    const parsed: unknown = { id: 'x' };
    await expect(verifyWebhook(parsed as Uint8Array, {}, KEY)).rejects.toThrow('express.raw');
  });
});

describe('errors and secrets', () => {
  it('keeps the API key out of every form of the client', () => {
    const client = new AlsoAskedClient('aa-sandbox-unit0000000000000000000000000000000000');
    for (const form of [
      String(client),
      inspect(client, { showHidden: true, depth: 5 }),
      JSON.stringify(client),
    ]) {
      expect(form).not.toContain('unit0000');
    }
  });

  it('recognises an error through the brand', () => {
    let caught: unknown;
    try {
      caught = new AlsoAskedClient('');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigurationError);
    expect(isAlsoAskedError(caught)).toBe(true);
    expect(isAlsoAskedError(new Error('x'))).toBe(false);
    expect(caught).not.toBeInstanceOf(APIError);
    expect(caught).not.toBeInstanceOf(RateLimitError);
  });

  it('serialises an error with its fields and without the cause', () => {
    let caught: unknown;
    try {
      caught = new AlsoAskedClient('aa-sandbox-x', { baseUrl: 'not a url' });
    } catch (error) {
      caught = error;
    }
    const json: Record<string, unknown> = JSON.parse(JSON.stringify(caught)) as Record<
      string,
      unknown
    >;
    expect(json['name']).toBe('ConfigurationError');
    expect(json['retryable']).toBe(false);
    expect(json['message']).toContain('valid URL');
    expect(json).not.toHaveProperty('cause');
  });
});

describe('construction', () => {
  it('exposes a newIdempotencyKey that is a UUID v4', () => {
    const client = new AlsoAskedClient('aa-sandbox-unit0000000000000000000000000000000000');
    expect(client.newIdempotencyKey()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });

  it('infers the environment from the key prefix', () => {
    expect(new AlsoAskedClient('aa-live-x').environment).toBe('live');
    expect(new AlsoAskedClient('aa-sandbox-x').environment).toBe('sandbox');
  });
});
