import { request as httpRequest } from 'node:http';
import { inspect } from 'node:util';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ConfigurationError,
  InvalidArgumentError,
  WebhookBodyTooLargeError,
  type WebhookEvent,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from '../../src/index.ts';
import { sampleWebhookBody, signWebhookForTesting } from '../../src/testing.ts';
import { verifyWebhook, verifyWebhookAt } from '../../src/webhooks.ts';
import { listen, NOW, WEBHOOK_KEY } from './support.ts';

describe('webhook verification', () => {
  it('verifies a signed body and rejects a tampered one', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const event = await verifyWebhookAt(() => NOW, body, headers, WEBHOOK_KEY);
    expect(event).toMatchObject({
      eventId: 'k3N8y7xBDvJMlXgy19pzKr14jGZamoQg',
      format: 'v1.1',
      type: 'search_succeeded',
      environment: 'live',
      search: {
        id: 'k3N8y7xBDvJMlXgY6JpzKr14jGZamoQg',
        status: 'success',
        depth: 3,
        isComplete: true,
        queries: [
          {
            term: 'When to plant out broad beans?',
            status: 'success',
            isSuccess: true,
          },
        ],
      },
    });
    expect(event.search.queries[0]?.results[0]).toMatchObject({
      question: 'When to plant out broad beans?',
      position: [1],
      aiOverview: true,
      answerHref: 'https://example.com/broad-beans/r1',
    });
    const tampered = body.slice();
    tampered[10] = (tampered[10] ?? 0) + 1;
    await expect(verifyWebhookAt(() => NOW, tampered, headers, WEBHOOK_KEY)).rejects.toMatchObject({
      reason: 'signature_mismatch',
    });
  });

  it('accepts any header-name casing', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const mixed = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name.replace(
          /(^|-)([a-z])/gu,
          (_m, dash: string, letter: string) => dash + letter.toUpperCase(),
        ),
        value,
      ]),
    );
    await expect(verifyWebhookAt(() => NOW, body, mixed, WEBHOOK_KEY)).resolves.toBeDefined();
  });

  it('never accepts a body it was not signed with', async () => {
    const headers = await signWebhookForTesting(
      sampleWebhookBody(),
      WEBHOOK_KEY,
      new Date(NOW * 1000),
    );
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: 64 }), async (other) => {
        await expect(
          verifyWebhookAt(() => NOW, other, headers, WEBHOOK_KEY),
        ).rejects.toBeInstanceOf(WebhookVerificationError);
      }),
      { numRuns: 25, seed: 20_261_215 },
    );
  });

  it('keeps the signing key out of every verification error form', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const tampered = body.slice();
    tampered[10] = (tampered[10] ?? 0) + 1;
    const malformed = new TextEncoder().encode('{}');
    const malformedHeaders = await signWebhookForTesting(
      malformed,
      WEBHOOK_KEY,
      new Date(NOW * 1000),
    );
    const errors = await Promise.all([
      verifyWebhookAt(() => NOW, tampered, headers, WEBHOOK_KEY).catch((error: unknown) => error),
      verifyWebhookAt(() => NOW, body, {}, WEBHOOK_KEY).catch((error: unknown) => error),
      verifyWebhookAt(() => NOW, body, headers, `${WEBHOOK_KEY} `).catch((error: unknown) => error),
      verifyWebhookAt(() => NOW, malformed, malformedHeaders, WEBHOOK_KEY).catch(
        (error: unknown) => error,
      ),
    ]);
    for (const error of errors) {
      expect(error).toBeInstanceOf(Error);
      for (const form of [
        String(error),
        inspect(error, { depth: 6, showHidden: true }),
        JSON.stringify(error) ?? '',
      ]) {
        expect(form).not.toContain(WEBHOOK_KEY);
      }
    }
  });

  it('refuses a parsed body with the framework fix in its message', async () => {
    const parsed: unknown = { id: 'x' };
    await expect(verifyWebhook(parsed as Uint8Array, {}, WEBHOOK_KEY)).rejects.toThrow(
      'express.raw',
    );
  });
});

describe('webhook request form', () => {
  it('reads a null body as an empty one, then fails on the signature header', async () => {
    const request = { headers: { get: (): string | null => null }, body: null };
    await expect(verifyWebhook(request, '0'.repeat(96))).rejects.toMatchObject({
      reason: 'missing_header',
    });
  });

  it('reads a null body as empty when the signature is valid', async () => {
    const headers = await signWebhookForTesting(
      new Uint8Array(0),
      WEBHOOK_KEY,
      new Date(NOW * 1000),
    );
    const request = {
      headers: { get: (name: string): string | null => headers[name.toLowerCase()] ?? null },
      body: null,
    };
    await expect(verifyWebhookAt(() => NOW, request, WEBHOOK_KEY)).rejects.toBeInstanceOf(
      WebhookMalformedBodyError,
    );
  });

  it('refuses a blank signing key', async () => {
    const request = { headers: { get: (): string | null => null }, body: null };
    await expect(verifyWebhook(request, ' ')).rejects.toBeInstanceOf(ConfigurationError);
  });

  it('answers a header Map with a verification error and a wide array with an argument error', async () => {
    const body = sampleWebhookBody();
    const headers = new Map<string, string>();
    await expect(
      verifyWebhook(body, headers as unknown as Headers, WEBHOOK_KEY),
    ).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(
      verifyWebhook(new Uint16Array(body) as unknown as Uint8Array, {}, WEBHOOK_KEY),
    ).rejects.toBeInstanceOf(InvalidArgumentError);
  });
});

describe('webhook inputs', () => {
  it('takes the first of a repeated header that the server joined into one string', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const joined = {
      'x-alsoasked-signature': `${headers['x-alsoasked-signature'] ?? ''}, ${'0'.repeat(96)}`,
      'x-alsoasked-timestamp': [`${headers['x-alsoasked-timestamp'] ?? ''}, 1`],
    };
    await expect(verifyWebhookAt(() => NOW, body, joined, WEBHOOK_KEY)).resolves.toBeDefined();
  });

  it('verifies the headers of a real request that repeats the signature header', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const server = await listen((request, response) => {
      verifyWebhookAt(() => NOW, body, request.headers, WEBHOOK_KEY).then(
        (event) => {
          response.writeHead(204, { 'x-event': event.eventId ?? '' }).end();
        },
        () => {
          response.writeHead(401).end();
        },
      );
    });
    try {
      const { port } = server;
      const answer = await new Promise<number>((resolve, reject) => {
        const outgoing = httpRequest(
          {
            port,
            method: 'POST',
            headers: {
              'x-alsoasked-signature': [headers['x-alsoasked-signature'] ?? '', '0'.repeat(96)],
              'x-alsoasked-timestamp': headers['x-alsoasked-timestamp'] ?? '',
            },
          },
          (incoming) => {
            incoming.resume();
            resolve(incoming.statusCode ?? 0);
          },
        );
        outgoing.on('error', reject);
        outgoing.end(body);
      });
      expect(answer).toBe(204);
    } finally {
      await server.close();
    }
  });

  it('still raises WebhookBodyTooLargeError when cancelling an over-cap reader fails', async () => {
    let cancelled = false;
    const signed = await signWebhookForTesting(
      new Uint8Array([1]),
      WEBHOOK_KEY,
      new Date(NOW * 1000),
    );
    const request = {
      headers: {
        get: (name: string): string | null => {
          const lower = name.toLowerCase();
          return lower === 'content-length' ? '11' : (signed[lower] ?? null);
        },
      },
      body: {
        getReader: () => ({
          read: async () => ({ done: true }),
          cancel: async (): Promise<void> => {
            cancelled = true;
            throw new Error('cancel failed');
          },
        }),
      },
    };
    await expect(
      verifyWebhookAt(() => NOW, request, WEBHOOK_KEY, { maxBodyBytes: 10 }),
    ).rejects.toBeInstanceOf(WebhookBodyTooLargeError);
    expect(cancelled).toBe(true);
  });

  it('refuses a body cap that is not a non-negative integer', async () => {
    const request = (): Request =>
      new Request('https://example.com/webhook', { method: 'POST', body: '{}' });
    for (const maxBodyBytes of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
      await expect(verifyWebhook(request(), WEBHOOK_KEY, { maxBodyBytes })).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
    }
    const text = '{}';
    const body = new TextEncoder().encode(text);
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const signed = new Request('https://example.com/webhook', {
      method: 'POST',
      headers,
      body: text,
    });
    await expect(
      verifyWebhookAt(() => NOW, signed, WEBHOOK_KEY, { maxBodyBytes: 1 }),
    ).rejects.toBeInstanceOf(WebhookBodyTooLargeError);
  });

  it('refuses an unknown option name', async () => {
    const request = new Request('https://example.com/webhook', { method: 'POST', body: '{}' });
    await expect(
      verifyWebhook(request, WEBHOOK_KEY, { maxBody: 1 } as never),
    ).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it('checks headers and tolerance before the signature or reading the body', async () => {
    const body = sampleWebhookBody();
    const stale = Math.trunc(NOW) - 301;
    const zeros = '0'.repeat(96);
    await expect(
      verifyWebhookAt(
        () => NOW,
        body,
        { 'x-alsoasked-timestamp': 'not-a-timestamp', 'x-alsoasked-signature': 'not-a-signature' },
        WEBHOOK_KEY,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_timestamp' });
    await expect(
      verifyWebhookAt(
        () => NOW,
        body,
        { 'x-alsoasked-timestamp': String(stale), 'x-alsoasked-signature': 'short' },
        WEBHOOK_KEY,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_signature_format' });
    await expect(
      verifyWebhookAt(
        () => NOW,
        body,
        { 'x-alsoasked-timestamp': String(stale), 'x-alsoasked-signature': zeros },
        WEBHOOK_KEY,
      ),
    ).rejects.toMatchObject({ reason: 'timestamp_outside_tolerance' });

    let read = false;
    let opened = false;
    const unread = (headers: Readonly<Record<string, string>>) => ({
      headers: {
        get: (name: string): string | null =>
          headers[name.toLowerCase()] ?? (name.toLowerCase() === 'content-length' ? '9999' : null),
      },
      body: {
        getReader: () => {
          opened = true;
          return {
            read: async () => {
              read = true;
              return { done: true };
            },
            cancel: async (): Promise<void> => undefined,
          };
        },
      },
    });
    for (const [headers, reason] of [
      [{}, 'missing_header'],
      [{ 'x-alsoasked-timestamp': 'bad', 'x-alsoasked-signature': zeros }, 'invalid_timestamp'],
      [
        { 'x-alsoasked-timestamp': String(stale), 'x-alsoasked-signature': 'short' },
        'invalid_signature_format',
      ],
      [
        { 'x-alsoasked-timestamp': String(stale), 'x-alsoasked-signature': zeros },
        'timestamp_outside_tolerance',
      ],
    ] as const) {
      await expect(
        verifyWebhookAt(() => NOW, unread(headers), WEBHOOK_KEY, { maxBodyBytes: 10 }),
      ).rejects.toMatchObject({ reason });
      expect(opened).toBe(false);
      expect(read).toBe(false);
    }
  });

  it('points an Express request at express.raw instead of crashing', async () => {
    const expressRequest = { headers: { 'x-alsoasked-signature': 'x' }, body: { parsed: true } };
    await expect(verifyWebhook(expressRequest as unknown as Request, WEBHOOK_KEY)).rejects.toThrow(
      'express.raw',
    );
  });
});

describe('v1 webhook bodies', () => {
  it('reports a v1 body whose queries or results have the wrong shape as malformed', async () => {
    const shapes = [
      '"queries":"x"',
      '"queries":[1]',
      '"queries":[{"term":"a","results":"x"}]',
      '"queries":[{"term":"a","results":[1]}]',
    ];
    for (const shape of shapes) {
      const body = new TextEncoder().encode(
        `{"id":"9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba","status":"success",${shape}}`,
      );
      const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
      await expect(verifyWebhookAt(() => NOW, body, headers, WEBHOOK_KEY)).rejects.toBeInstanceOf(
        WebhookMalformedBodyError,
      );
    }
  });
  it('reports an event_id or id that is not a JSON string as malformed', async () => {
    const bodies = [
      '{"event_id":12345,"event_type":"search_succeeded","id":"9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba"}',
      '{"event_id":"4Jk2mQ9xVb7NzR1cT8yHp3LdWs6FgE0a","event_type":"search_succeeded","id":12345}',
      '{"event_id":null,"id":"9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba"}',
      '{"id":12345,"status":"success"}',
    ];
    for (const text of bodies) {
      const body = new TextEncoder().encode(text);
      const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
      await expect(verifyWebhookAt(() => NOW, body, headers, WEBHOOK_KEY)).rejects.toBeInstanceOf(
        WebhookMalformedBodyError,
      );
    }
  });
});

describe('webhook argument mistakes', () => {
  it('reports an unset signing key as a configuration problem, whatever the form', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    await expect(verifyWebhook(body, headers, undefined as never)).rejects.toBeInstanceOf(
      ConfigurationError,
    );
    const request = new Request('https://example.com/hook', { method: 'POST', headers, body });
    await expect(verifyWebhook(request, undefined as never)).rejects.toBeInstanceOf(
      ConfigurationError,
    );
  });

  it('names missing headers and an ArrayBuffer body', async () => {
    const body = sampleWebhookBody();
    await expect(verifyWebhook(body, undefined as never, WEBHOOK_KEY)).rejects.toMatchObject({
      argument: 'headers',
    });
    await expect(verifyWebhook(body.buffer as never, {}, WEBHOOK_KEY)).rejects.toThrow(
      'new Uint8Array(buffer)',
    );
  });
});

describe('verifying a request that was already read', () => {
  it('says to verify before reading it, not a raw TypeError', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    const request = new Request('https://example.com/hook', { method: 'POST', headers, body });
    await request.text();
    await expect(verifyWebhookAt(() => NOW, request, WEBHOOK_KEY)).rejects.toMatchObject({
      argument: 'request',
    });
  });
});

describe('webhook verification edges', () => {
  it('refuses a signing key that starts or ends with a space or a character outside printable ASCII', async () => {
    const body = sampleWebhookBody();
    for (const key of ['', ' ', `${WEBHOOK_KEY} `, `﻿${WEBHOOK_KEY}`, `${WEBHOOK_KEY}\u001C`]) {
      await expect(verifyWebhookAt(() => NOW, body, {}, key)).rejects.toBeInstanceOf(
        ConfigurationError,
      );
    }
  });

  it('counts a header that is empty after trimming as missing', async () => {
    const body = sampleWebhookBody();
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    for (const blank of [
      { ...headers, 'x-alsoasked-timestamp': '' },
      { ...headers, 'x-alsoasked-signature': ' \t ' },
    ]) {
      await expect(verifyWebhookAt(() => NOW, body, blank, WEBHOOK_KEY)).rejects.toMatchObject({
        reason: 'missing_header',
      });
    }
  });

  it('reports an authentic body that starts with a byte order mark as malformed', async () => {
    const body = new Uint8Array([0xef, 0xbb, 0xbf, ...sampleWebhookBody()]);
    const headers = await signWebhookForTesting(body, WEBHOOK_KEY, new Date(NOW * 1000));
    await expect(verifyWebhookAt(() => NOW, body, headers, WEBHOOK_KEY)).rejects.toBeInstanceOf(
      WebhookMalformedBodyError,
    );
  });
});

describe('v1 webhook normalisation', () => {
  const result = (question: string, results: unknown[] = []): Record<string, unknown> => ({
    question,
    results,
  });

  async function decodeV1(body: Record<string, unknown>): Promise<WebhookEvent> {
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const headers = await signWebhookForTesting(bytes, WEBHOOK_KEY, new Date(NOW * 1000));
    return await verifyWebhookAt(() => NOW, bytes, headers, WEBHOOK_KEY);
  }

  it('keeps every query of a successful search, a query without results with an empty status', async () => {
    const event = await decodeV1({
      id: 'abc',
      status: 'success',
      queries: [
        { term: 'a', results: [result('q1')] },
        { term: 'b', results: [] },
      ],
    });
    expect(event.search.queries.map((query) => [query.term, query.status])).toEqual([
      ['a', 'success'],
      ['b', ''],
    ]);
  });

  it('removes top-level copies as a multiset, keeping a root equal to a nested result', async () => {
    const child = result('child');
    const event = await decodeV1({
      id: 'abc',
      status: 'success',
      queries: [
        {
          term: 'a',
          // A child listed again as a copy, and a root whose content equals the child of another root.
          results: [result('parent', [child]), child, result('other', [child]), child],
        },
      ],
    });
    const roots = event.search.queries[0]?.results.map((item) => item.question);
    expect(roots).toEqual(['parent', 'other']);

    const rootEqualsNested = await decodeV1({
      id: 'abc',
      status: 'success',
      queries: [{ term: 'a', results: [result('parent', [child]), child, child] }],
    });
    expect(rootEqualsNested.search.queries[0]?.results.map((item) => item.question)).toEqual([
      'parent',
      'child',
    ]);

    const plain = await decodeV1({
      id: 'abc',
      status: 'success',
      queries: [{ term: 'a', results: [result('only', [result('nested')]), result('nested')] }],
    });
    expect(plain.search.queries[0]?.results.map((item) => item.question)).toEqual(['only']);

    const sandbox = await decodeV1({
      id: 'abc',
      status: 'success',
      queries: [{ term: 'a', results: [result('x', [result('y')]), result('y', [result('z')])] }],
    });
    expect(sandbox.search.queries[0]?.results.map((item) => item.question)).toEqual(['x', 'y']);
  });
});
