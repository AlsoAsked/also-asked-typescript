import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  AlsoAskedClient,
  APIError,
  ConfigurationError,
  isAlsoAskedError,
  RateLimitError,
} from '../../src/index.ts';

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

describe('error classes defined by an app', () => {
  it('keep the ordinary instanceof rules', () => {
    class AppError extends APIError {}
    const error = new AppError('app');
    expect(error).toBeInstanceOf(AppError);
    expect(error).toBeInstanceOf(APIError);
    expect(new APIError('sdk')).not.toBeInstanceOf(AppError);
  });
});
