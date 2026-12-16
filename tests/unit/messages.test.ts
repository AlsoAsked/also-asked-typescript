import { describe, expect, it } from 'vitest';
import {
  APIConnectionError,
  APITimeoutError,
  MethodNotAllowedError,
  RateLimitError,
  SearchOutcomeUnknownError,
  UnexpectedResponseError,
  ValidationError,
} from '../../src/index.ts';
import { ACCOUNT, scripted } from './support.ts';

describe('error messages', () => {
  it('says 1 attempt in the singular and N attempts in the plural', async () => {
    const singular = scripted([{ fault: 'reset' }], { maxRetries: 0 });
    const one = await singular.client.startSearch('x').catch((caught: unknown) => caught);
    expect(one).toBeInstanceOf(SearchOutcomeUnknownError);
    expect((one as Error).message).toContain('after 1 attempt.');
    expect((one as Error).message).not.toContain('1 attempts');

    const plural = scripted([{ fault: 'reset' }], { maxRetries: 1 });
    const two = await plural.client.startSearch('x').catch((caught: unknown) => caught);
    expect(two).toBeInstanceOf(SearchOutcomeUnknownError);
    expect((two as Error).message).toContain('after 2 attempts.');
  });

  it('lists request IDs in order, and falls back to the Ray ID or last response time', async () => {
    const withIds = scripted(
      [
        {
          status: 503,
          body: { status: 'service_unavailable', message: 'down' },
          headers: { 'x-request-id': 'req_1' },
        },
        {
          status: 503,
          body: { status: 'service_unavailable', message: 'down' },
          headers: { 'x-request-id': 'req_2' },
        },
      ],
      { maxRetries: 1 },
    );
    const ids = await withIds.client.getAccount().catch((caught: unknown) => caught);
    expect((ids as Error).message).toContain('down Request IDs: req_1, req_2.');

    const withRay = scripted([{ status: 503, body: 'down', headers: { 'cf-ray': 'ray-a' } }], {
      maxRetries: 0,
    });
    const ray = await withRay.client.getAccount().catch((caught: unknown) => caught);
    expect((ray as Error).message).toContain(
      'No request ID; Ray ID ray-a, last response at 2026-12-01T12:00:00Z, GET /account.',
    );

    const plain = scripted([{ status: 503, body: 'down' }], { maxRetries: 0 });
    const lastResponse = await plain.client.getAccount().catch((caught: unknown) => caught);
    expect((lastResponse as Error).message).toContain(
      'No request ID; last response at 2026-12-01T12:00:00Z, GET /account.',
    );

    const reset = scripted([{ fault: 'reset' }], { maxRetries: 0 });
    const noResponse = await reset.client.getAccount().catch((caught: unknown) => caught);
    expect(noResponse).toBeInstanceOf(APIConnectionError);
    expect((noResponse as Error).message).toContain(
      'No response; last attempt sent at 2026-12-01T12:00:00Z, GET /account.',
    );

    const notSent = scripted([]);
    const none = await notSent.client
      .performSearch('x', { waitTimeout: 0 })
      .catch((caught: unknown) => caught);
    expect(none).toBeInstanceOf(APITimeoutError);
    expect(none).toMatchObject({ attempts: 0 });
    expect((none as Error).message).toContain('No request was sent, POST /search.');
  });

  it('states a rate-limit wait in whole seconds, and when Retry-After is absent', async () => {
    const limited = scripted(
      [
        {
          status: 429,
          body: { status: 'rate_limit_exceeded', message: 'slow down' },
          headers: { 'retry-after': '3' },
        },
      ],
      { maxRetries: 0 },
    );
    const error = await limited.client.getAccount().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as Error).message).toContain('slow down Retry after 3 seconds.');
    expect((error as Error).message).not.toContain('reset');

    const unstated = scripted(
      [
        {
          status: 429,
          body: { status: 'rate_limit_exceeded', message: 'slow down' },
        },
      ],
      { maxRetries: 0 },
    );
    const noWait = await unstated.client.getAccount().catch((caught: unknown) => caught);
    expect(noWait).toBeInstanceOf(RateLimitError);
    expect((noWait as Error).message).toContain(
      'The response had no Retry-After; wait before retrying.',
    );
  });

  it('names Cloudflare fallbacks for malformed error_code and missing Ray ID', async () => {
    const malformed = scripted(
      [
        {
          status: 502,
          body: { status: 502, error_code: { bad: true }, ray_id: ['not', 'a', 'string'] },
        },
      ],
      { maxRetries: 0 },
    );
    const unknown = await malformed.client.getAccount().catch((caught: unknown) => caught);
    expect((unknown as Error).message).toContain(
      'Cloudflare returned error unknown (502). Ray ID unknown.',
    );

    const withWait = scripted(
      [
        {
          status: 429,
          body: { status: 429, error_code: '1015', ray_id: 'ray-b' },
          headers: { 'retry-after': '2' },
        },
      ],
      { maxRetries: 0 },
    );
    const wait = await withWait.client.getAccount().catch((caught: unknown) => caught);
    expect(wait).toBeInstanceOf(RateLimitError);
    expect((wait as Error).message).toContain(
      'Cloudflare returned error 1015 (429). Ray ID ray-b. Retry after 2 seconds.',
    );

    const numericCode = scripted(
      [{ status: 502, body: { status: 502, error_code: 123, ray_id: '' } }],
      { maxRetries: 0 },
    );
    const code = await numericCode.client.getAccount().catch((caught: unknown) => caught);
    expect((code as Error).message).toContain(
      'Cloudflare returned error 123 (502). Ray ID unknown.',
    );
  });

  it('carries the server fields for field errors, Allow and Location without letting them replace the class', async () => {
    const invalid = scripted(
      [
        {
          status: 422,
          body: {
            status: 'validation',
            message: 'bad input',
            errors: [
              { field: 'terms', message: 'wrong' },
              { field: null, message: 'other' },
            ],
          },
        },
      ],
      { maxRetries: 0 },
    );
    const validation = await invalid.client.startSearch('x').catch((caught: unknown) => caught);
    expect(validation).toBeInstanceOf(ValidationError);
    expect(validation).toMatchObject({
      type: 'validation',
      fieldErrors: [
        { field: 'terms', message: 'wrong' },
        { field: null, message: 'other' },
      ],
    });

    const method = scripted(
      [
        {
          status: 405,
          body: { status: 'method_not_allowed', message: 'nope' },
          headers: { allow: 'GET, POST' },
        },
      ],
      { maxRetries: 0 },
    );
    const notAllowed = await method.client.getAccount().catch((caught: unknown) => caught);
    expect(notAllowed).toBeInstanceOf(MethodNotAllowedError);
    expect(notAllowed).toMatchObject({ allow: 'GET, POST', type: 'method_not_allowed' });

    const redirect = scripted([
      {
        status: 302,
        body: { status: 'internal_server', message: 'server text' },
        headers: { location: 'https://elsewhere.example/v1.1/account' },
      },
    ]);
    const moved = await redirect.client.getAccount().catch((caught: unknown) => caught);
    expect(moved).toBeInstanceOf(UnexpectedResponseError);
    expect(moved).toMatchObject({
      statusCode: 302,
      location: 'https://elsewhere.example/v1.1/account',
    });
    expect((moved as Error).message).toContain('https://elsewhere.example/v1.1/account');
  });

  it('still decodes a complete account response after a previous error attempt', async () => {
    const recovered = scripted(
      [
        {
          status: 503,
          body: { status: 'service_unavailable', message: 'down' },
          headers: { 'x-request-id': 'req_retry' },
        },
        { body: ACCOUNT, headers: { 'x-request-id': 'req_ok' } },
      ],
      { maxRetries: 1 },
    );
    const account = await recovered.client.getAccount();
    expect(account.credits).toBe(110);
    expect(account.meta.requestId).toBe('req_ok');
  });
});
