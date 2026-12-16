import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlsoAskedClient, ConfigurationError, InvalidArgumentError } from '../../src/index.ts';
import { ACCOUNT, listen, scripted } from './support.ts';

describe('construction', () => {
  it('exposes a newIdempotencyKey that is a UUID v4', () => {
    const client = new AlsoAskedClient('aa-sandbox-unit0000000000000000000000000000000000');
    expect(client.newIdempotencyKey()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });

  it('creates a different idempotency key after close without sending anything', () => {
    const { client, requests } = scripted([], {}, () => ({ newKey: () => randomUUID() }));
    const before = client.newIdempotencyKey();
    client.close();
    const after = client.newIdempotencyKey();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
    expect(after).toMatch(uuid);
    expect(after).not.toBe(before);
    expect(client.newIdempotencyKey()).toMatch(uuid);
    expect(requests).toHaveLength(0);
  });

  it('infers the environment from the key prefix', () => {
    expect(new AlsoAskedClient('aa-live-x').environment).toBe('live');
    expect(new AlsoAskedClient('aa-sandbox-x').environment).toBe('sandbox');
  });
});

describe('configuration', () => {
  it('refuses a key or suffix a header cannot carry, before any request', () => {
    for (const make of [
      () => new AlsoAskedClient('aa-sandbox-ab\u2192cd'),
      () => new AlsoAskedClient('aa-sandbox-abcd', { userAgentSuffix: 'my-app \u{1F680}' }),
    ]) {
      expect(make).toThrow(ConfigurationError);
    }
    expect(() => new AlsoAskedClient('aa-sandbox-ab\u2192cd')).not.toThrow(/\u2192/u);
  });

  it('refuses terms that are empty, not text or a sparse array, before any request', async () => {
    const client = new AlsoAskedClient('aa-sandbox-unit0000000000000000000000000000000000');
    for (const terms of [[], [1], new Array<string>(2)]) {
      await expect(client.performSearch(terms as string[])).rejects.toBeInstanceOf(
        InvalidArgumentError,
      );
    }
  });

  it('refuses a base URL with a query or fragment and a requestTimeout of zero', () => {
    for (const options of [
      { baseUrl: 'https://example.com/v1.1?tenant=a' },
      { baseUrl: 'https://example.com/v1.1#top' },
      { baseUrl: 'https://user:pass@example.com/v1.1' },
      { requestTimeout: 0 },
    ]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', options)).toThrow(ConfigurationError);
    }
  });

  it('refuses every call after close, sending nothing', async () => {
    const { client, requests } = scripted([{ body: { id: 'x', credits: 1 } }], {}, () => ({
      newKey: () => randomUUID(),
    }));
    client.close();
    client.close();
    const closed = expect.objectContaining({
      name: 'ConfigurationError',
      message: expect.stringContaining('closed'),
    });
    await expect(client.getAccount()).rejects.toThrow(closed);
    await expect(client.performSearch('a')).rejects.toThrow(closed);
    await expect(client.startSearch('a')).rejects.toThrow(closed);
    await expect(client.waitForSearch('abc')).rejects.toThrow(closed);
    await expect(client.getSearch('abc')).rejects.toThrow(closed);
    await expect(client.deleteSearch('abc')).rejects.toThrow(closed);
    await expect(client.listSearches()).rejects.toThrow(closed);
    expect(() => client.iterateSearches()).toThrow(closed);
    expect(client.newIdempotencyKey()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(requests).toHaveLength(0);
  });

  it('refuses the base URLs the contract refuses, as written and never trimmed', () => {
    for (const baseUrl of [
      'https://api.example.test/v1',
      'https://api.example.test/v1/',
      'https://api.example.test/gateway/v1',
      'https://api.example.test//v1.1',
      'https://api.example.test/v1.1//',
      'https://api.example.test/v1.1?',
      'https://api.example.test/v1.1#',
      'https://user:pass@example.com/v1.1',
      'https://ex\u00e4mple.test/v1.1',
      'https://api.example.test:0/v1.1',
      'https://api.example.test:65536/v1.1',
      'https://api.example.test:/v1.1',
      'http://127.0.0.1:/v1.1',
      ' https://api.example.test/v1.1',
      'https://api.example.test/v1.1 ',
      'https://api.example.test/v1.1\n',
      'http://127.1/v1.1',
      'http://[::ffff:127.0.0.1]/v1.1',
      'http://0.0.0.0/v1.1',
    ]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', { baseUrl })).toThrow(
        ConfigurationError,
      );
    }
    expect(
      () => new AlsoAskedClient('aa-sandbox-unit0000', { baseUrl: 'https://x.test/v1' }),
    ).toThrow('Use /v1.1 instead');
    for (const baseUrl of [
      'https://xn--exmple-cua.test/v1.1',
      'https://api.example.test:65535/v1.1',
      'https://api.example.test/v1/gateway/v1.1',
      'https://api.example.test/v1.1/a.b',
      'http://localhost/v1.1',
      'http://127.8.9.10:8080/v1.1',
      'http://[::1]:8080/v1.1/',
    ]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', { baseUrl })).not.toThrow();
    }
  });

  it('refuses base URLs with dot segments, backslashes or whitespace/control characters anywhere', () => {
    for (const baseUrl of [
      'https://api.example.test/v1.1/..',
      'https://api.example.test/v1.1/%2e%2e',
      'https://api.example.test/v1.1/%2e%2E',
      'https://api.example.test/v1.1/%2e%2e/foo',
      'https://api.example.test/v1.1/./gateway',
      'https://api.example.test/v1.1/.%2e',
      'https://api.example.test/v1.1/%2e.',
      'https://api.example.test/v1.1/%2e',
      'https://api.example.test/v1.1\\gateway',
      'https://api.example.test/v1.1\\',
      'https://api.example.test\\gateway/v1.1',
      'https://api.example.test/v1.1/.\t./gateway',
      'https://api.example.test/v\t1.1',
      'https://api.example.test/v1.1/\nfoo',
      'https://api.example.test/v1.1/a b',
      'https://api.example.test/v1.1/a\u00a0b',
    ]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', { baseUrl })).toThrow(
        ConfigurationError,
      );
    }
    expect(
      () =>
        new AlsoAskedClient('aa-sandbox-unit0000', {
          baseUrl: 'https://api.example.test/v1.1/..',
        }),
    ).toThrow('dot segments');
    expect(
      () =>
        new AlsoAskedClient('aa-sandbox-unit0000', {
          baseUrl: 'https://api.example.test/v1.1/%2e%2E',
        }),
    ).toThrow('dot segments');
    expect(
      () =>
        new AlsoAskedClient('aa-sandbox-unit0000', {
          baseUrl: 'https://api.example.test/v1.1\\',
        }),
    ).toThrow('backslashes');
    expect(
      () =>
        new AlsoAskedClient('aa-sandbox-unit0000', {
          baseUrl: 'https://api.example.test/v1.1\\..\\..\\v1',
        }),
    ).toThrow('Use /v1.1 instead');
  });

  it('refuses runtime option values of the wrong type', () => {
    for (const options of [
      { maxRetries: null },
      { requestTimeout: null },
      { maxRetryWait: null },
      { userAgentSuffix: null },
      { userAgentSuffix: 5 },
      { baseUrl: null },
      { baseUrl: 5 },
      { httpClient: null },
    ] as never[]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', options)).toThrow(ConfigurationError);
    }
  });

  it('refuses unknown client option names', () => {
    for (const options of [{ maxRetry: 1 }, { fetch }] as never[]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', options)).toThrow(ConfigurationError);
    }
    expect(() => new AlsoAskedClient('aa-sandbox-unit0000', { maxRetry: 1 } as never)).toThrow(
      'maxRetry',
    );
  });

  it('refuses unknown option names on calls', async () => {
    const client = new AlsoAskedClient('aa-sandbox-unit0000');
    await expect(client.getAccount({ bogus: true } as never)).rejects.toThrow(InvalidArgumentError);
    await expect(client.listSearches({ limit: 1 } as never)).rejects.toThrow(InvalidArgumentError);
    await expect(client.performSearch('a', { maxRetry: 1 } as never)).rejects.toThrow(
      InvalidArgumentError,
    );
    await expect(client.waitForSearch('abc', { timeout: 1 } as never)).rejects.toThrow(
      InvalidArgumentError,
    );
    expect(() => client.iterateSearches({ limit: 1 } as never)).toThrow(InvalidArgumentError);
  });

  it('refuses to run in a browser', () => {
    vi.stubGlobal('window', { document: {} });
    try {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000')).toThrow(ConfigurationError);
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000')).toThrow('browser');
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal('window', {});
    try {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000')).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a negative, NaN or infinite retry option or duration', () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [{ maxRetries: -1 }, 'maxRetries'],
      [{ maxRetries: Number.NEGATIVE_INFINITY }, 'maxRetries'],
      [{ maxRetries: Number.NaN }, 'maxRetries'],
      [{ maxRetries: Number.POSITIVE_INFINITY }, 'maxRetries'],
      [{ maxRetries: 1.5 }, 'maxRetries'],
      [{ maxRetryWait: -1 }, 'maxRetryWait'],
      [{ maxRetryWait: Number.NEGATIVE_INFINITY }, 'maxRetryWait'],
      [{ maxRetryWait: Number.NaN }, 'maxRetryWait'],
      [{ maxRetryWait: Number.POSITIVE_INFINITY }, 'maxRetryWait'],
      [{ requestTimeout: -1 }, 'requestTimeout'],
      [{ requestTimeout: Number.NaN }, 'requestTimeout'],
      [{ requestTimeout: Number.POSITIVE_INFINITY }, 'requestTimeout'],
    ];
    for (const [options, message] of cases) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', options)).toThrow(ConfigurationError);
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', options)).toThrow(message);
    }
    expect(
      () => new AlsoAskedClient('aa-sandbox-unit0000', { maxRetries: 0, maxRetryWait: 0 }),
    ).not.toThrow();
  });

  describe('from the environment', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('reads the key and base URL from the environment', async () => {
      const server = await listen((_request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(ACCOUNT));
      });
      try {
        vi.stubEnv('ALSOASKED_API_KEY', 'aa-sandbox-env0000000000000000');
        vi.stubEnv('ALSOASKED_BASE_URL', server.base);
        expect((await AlsoAskedClient.fromEnv().getAccount()).credits).toBe(110);
      } finally {
        await server.close();
      }
    });

    it('refuses to construct without a key in the environment', () => {
      vi.stubEnv('ALSOASKED_API_KEY', undefined);
      expect(() => AlsoAskedClient.fromEnv()).toThrow(ConfigurationError);
    });

    it('does not read ALSOASKED_BASE_URL when baseUrl is passed', () => {
      vi.stubEnv('ALSOASKED_API_KEY', 'aa-sandbox-env0000000000000000');
      // Plain http to a non-loopback host would fail construction if `fromEnv` read this variable.
      vi.stubEnv('ALSOASKED_BASE_URL', 'http://api.example.test/v1.1');
      expect(() => AlsoAskedClient.fromEnv({ baseUrl: 'http://127.0.0.1:1/v1.1' })).not.toThrow();
    });
  });

  it('treats an environment that refuses to be read as unset', () => {
    vi.stubGlobal('process', {
      env: new Proxy(
        {},
        {
          get(): never {
            throw new Error('NotCapable: read access to the environment is denied');
          },
        },
      ),
    });
    try {
      expect(() => AlsoAskedClient.fromEnv()).toThrow(ConfigurationError);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
