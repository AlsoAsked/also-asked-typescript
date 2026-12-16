import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIConnectionError,
  APIError,
  ConfigurationError,
  isAlsoAskedError,
  MethodNotAllowedError,
  RateLimitError,
  UnexpectedResponseError,
  ValidationError,
} from '../../src/index.ts';
import { ACCOUNT, scripted } from './support.ts';

function formsOf(error: unknown): string[] {
  const forms: string[] = [];
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    forms.push(
      String(current),
      inspect(current, { depth: 10, showHidden: true }),
      JSON.stringify(current) ?? '',
    );
    current = current.cause;
  }
  return forms;
}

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

  it('serialises an error with its fields and without its actual cause', async () => {
    const cause = new Error('the transport failed');
    const client = new AlsoAskedClient('aa-sandbox-x', {
      httpClient: () => Promise.reject(cause),
      maxRetries: 0,
    });
    const caught = await client.getAccount().catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(APIConnectionError);
    const error = caught as APIConnectionError;
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).message).toBe('the transport failed');
    const json: Record<string, unknown> = JSON.parse(JSON.stringify(error)) as Record<
      string,
      unknown
    >;
    expect(json['name']).toBe('APIConnectionError');
    expect(json['retryable']).toBe(true);
    expect(json['attempts']).toBe(1);
    expect(json['message']).toContain('No response from the AlsoAsked API');
    expect(json).not.toHaveProperty('cause');
    expect(JSON.stringify(json)).not.toContain('the transport failed');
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

describe('server text redaction', () => {
  const KEY = 'aa-sandbox-unit0000000000000000000000000000000000';

  function clientWith(steps: Parameters<typeof scripted>[0], options = { maxRetries: 0 }) {
    return scripted(steps, options).client;
  }

  it('redacts the API key from validation messages, field errors, request IDs and body excerpts', async () => {
    const error = await clientWith([
      {
        status: 422,
        headers: {
          'content-type': 'application/json',
          'x-request-id': `req-${KEY}`,
          'cf-ray': `ray-${KEY}`,
        },
        body: {
          status: 'validation',
          message: `no ${KEY}`,
          errors: [{ field: KEY, message: `bad ${KEY}` }],
        },
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({
      type: 'validation',
      message: expect.stringContaining('no [redacted]'),
      requestId: 'req-[redacted]',
      rayId: 'ray-[redacted]',
      requestIds: ['req-[redacted]'],
      rayIds: ['ray-[redacted]'],
      fieldErrors: [{ field: '[redacted]', message: 'bad [redacted]' }],
    });
    for (const form of formsOf(error)) {
      expect(form).not.toContain(KEY);
    }
  });

  it('redacts untyped message text, error type, Allow and Location headers', async () => {
    const message = await clientWith([
      {
        status: 503,
        headers: { 'content-type': `text/${KEY}` },
        body: { message: `echo ${KEY}` },
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(message).toBeInstanceOf(APIError);
    expect(message).toMatchObject({
      message: expect.stringContaining('echo [redacted]'),
      bodyExcerpt: expect.stringContaining('[redacted]'),
      contentType: 'text/[redacted]',
    });
    expect(JSON.stringify(message)).not.toContain(KEY);

    const type = await clientWith([
      {
        status: 403,
        headers: { 'content-type': 'application/json' },
        body: { status: KEY, message: `x ${KEY}` },
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(type).toMatchObject({
      type: '[redacted]',
      message: expect.stringContaining('x [redacted]'),
    });

    const notAllowed = await clientWith([
      {
        status: 405,
        headers: {
          'content-type': 'application/json',
          allow: `GET, ${KEY}`,
        },
        body: { status: 'method_not_allowed', message: 'no' },
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(notAllowed).toBeInstanceOf(MethodNotAllowedError);
    expect(notAllowed).toMatchObject({ allow: 'GET, [redacted]' });

    const redirect = await clientWith([
      {
        status: 302,
        headers: { location: `https://example.test/${KEY}` },
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(redirect).toBeInstanceOf(UnexpectedResponseError);
    expect(redirect).toMatchObject({
      location: 'https://example.test/[redacted]',
      message: expect.stringContaining('https://example.test/[redacted]'),
    });

    for (const error of [message, type, notAllowed, redirect]) {
      for (const form of formsOf(error)) {
        expect(form).not.toContain(KEY);
      }
    }
  });

  it('redacts body excerpts, Content-Encoding text and decode causes', async () => {
    const untyped = await clientWith([
      {
        status: 503,
        headers: { 'content-type': 'text/plain' },
        body: `server echo ${KEY} end`,
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(untyped).toBeInstanceOf(APIError);
    expect(untyped).toMatchObject({
      bodyExcerpt: 'server echo [redacted] end',
    });

    const encoding = await clientWith([
      {
        status: 200,
        headers: { 'content-encoding': `x-${KEY}` },
        body: '{}',
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(encoding).toBeInstanceOf(UnexpectedResponseError);
    expect(encoding).toMatchObject({
      message: expect.stringContaining('Content-Encoding x-[redacted]'),
    });

    const malformed = await clientWith([
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: `{"id":"${KEY}"`,
      },
    ])
      .getAccount()
      .catch((caught: unknown) => caught);
    expect(malformed).toBeInstanceOf(UnexpectedResponseError);
    expect(malformed).toMatchObject({ bodyExcerpt: `{"id":"[redacted]"` });
    expect(malformed).toHaveProperty('cause');
    for (const error of [untyped, encoding, malformed]) {
      for (const form of formsOf(error)) {
        expect(form).not.toContain(KEY);
      }
    }
  });

  it('leaves successful response bodies and metadata unchanged even when they contain the API key', async () => {
    for (const key of [KEY, '1', 'a']) {
      const httpClient = (): Promise<Response> =>
        Promise.resolve(
          Response.json(
            {
              ...ACCOUNT,
              name: `name ${key}`,
              email: `${key}@example.com`,
              credits: 110,
              web_credits: 100,
              api_credits: 10,
            },
            {
              headers: {
                'Content-Type': 'application/json',
                'X-Request-Id': `req-${key}`,
                'CF-Ray': `ray-${key}`,
                'X-AlsoAsked-Credits': '110',
                'X-RateLimit-Limit': '200',
                'X-RateLimit-Remaining': '199',
                'X-RateLimit-Reset': '1796126700',
              },
            },
          ),
        );
      const client = new AlsoAskedClient(key, {
        baseUrl: 'https://api.example.test/v1.1',
        httpClient,
        maxRetries: 0,
      });
      const account = await client.getAccount();
      expect(account.name).toBe(`name ${key}`);
      expect(account.email).toBe(`${key}@example.com`);
      expect(account.credits).toBe(110);
      expect(account.planCredits).toBe(100);
      expect(account.payAsYouGoCredits).toBe(10);
      expect(account.meta).toMatchObject({
        requestId: `req-${key}`,
        rayId: `ray-${key}`,
        credits: 110,
        rateLimit: { limit: 200, remaining: 199, resetAt: new Date(1_796_126_700_000) },
      });
    }
  });
});
