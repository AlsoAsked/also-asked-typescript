import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlsoAskedClient, ConfigurationError, InvalidArgumentError } from '../../src/index.ts';
import { logMessage } from '../../src/internal/logging.ts';
import { ACCOUNT, listen, scripted } from './support.ts';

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

  it('refuses the base URLs the contract refuses after standard URL parsing', () => {
    for (const baseUrl of [
      'https://api.example.test/v1',
      'https://api.example.test/v1/',
      'https://api.example.test/gateway/v1',
      'https://api.example.test/v1.1?tenant=a',
      'https://api.example.test/v1.1#top',
      'https://user:pass@example.com/v1.1',
      'http://api.example.test/v1.1',
      'ftp://api.example.test/v1.1',
      'https://api.example.test',
      'https://api.example.test/',
      'http://localhost.example.test/v1.1',
      'http://127.0.0.1.example.test/v1.1',
      'http://10.0.0.1/v1.1',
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
      'https://ex\u00e4mple.test/v1.1',
      'https://api.example.test:65535/v1.1',
      'https://api.example.test/v1/gateway/v1.1',
      'https://api.example.test/v1.1/a.b',
      'https://api.example.test/v1.1/',
      'https://api.example.test/v1.1//',
      'https://api.example.test/v1.1/a b',
      ' https://api.example.test/v1.1 ',
      'http://localhost/v1.1',
      'http://127.8.9.10:8080/v1.1',
      'http://[::1]:8080/v1.1/',
    ]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', { baseUrl })).not.toThrow();
    }
  });

  it('leaves base URL forms outside the contract to the standard URL parser', () => {
    // The standard parser resolves dot segments, normalises hosts and trims surrounding whitespace.
    expect(
      () =>
        new AlsoAskedClient('aa-sandbox-unit0000', {
          baseUrl: 'https://api.example.test/v1.1/../v1.1',
        }),
    ).not.toThrow();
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
      { fetch: null },
      { logger: 'log' },
      { dangerouslyAllowBrowser: null },
      { dangerouslyAllowBrowser: 1 },
    ] as never[]) {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000', options)).toThrow(ConfigurationError);
    }
  });

  it('refuses unknown client option names', () => {
    for (const options of [{ maxRetry: 1 }, { log: () => undefined }] as never[]) {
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

  it('refuses to run in a browser unless dangerouslyAllowBrowser is set', () => {
    vi.stubGlobal('window', { document: {} });
    try {
      expect(() => new AlsoAskedClient('aa-sandbox-unit0000')).toThrow(ConfigurationError);
      for (const phrase of ['browser', 'jsdom', 'happy-dom', 'dangerouslyAllowBrowser']) {
        expect(() => new AlsoAskedClient('aa-sandbox-unit0000')).toThrow(phrase);
      }
      expect(
        () => new AlsoAskedClient('aa-sandbox-unit0000', { dangerouslyAllowBrowser: true }),
      ).not.toThrow();
      expect(
        () => new AlsoAskedClient('aa-sandbox-unit0000', { dangerouslyAllowBrowser: false }),
      ).toThrow(ConfigurationError);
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

  it('accepts fetch as an alias of httpClient, but not both', async () => {
    let calls = 0;
    // A plain wrapper, not the runtime's own fetch type: it has no runtime-specific properties.
    const fakeFetch = (_url: string, _init?: RequestInit): Promise<Response> => {
      calls += 1;
      return Promise.resolve(Response.json(ACCOUNT));
    };
    const client = new AlsoAskedClient('aa-sandbox-unit0000', { fetch: fakeFetch });
    expect((await client.getAccount()).credits).toBe(110);
    expect(calls).toBe(1);
    expect(
      () => new AlsoAskedClient('aa-sandbox-unit0000', { httpClient: fakeFetch, fetch: fakeFetch }),
    ).toThrow(ConfigurationError);
  });

  it('runs with a default-constructed injected client over the platform fetch', async () => {
    const server = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(ACCOUNT));
    });
    try {
      const client = new AlsoAskedClient('aa-sandbox-unit0000', {
        baseUrl: server.base,
        httpClient: globalThis.fetch,
      });
      expect((await client.getAccount()).credits).toBe(110);
    } finally {
      await server.close();
    }
  });

  it('logs request attempts, responses and retries without the API key or bodies', async () => {
    const messages: string[] = [];
    const { client } = scripted([{ status: 503, body: 'down' }, { body: ACCOUNT }], {
      maxRetries: 1,
      logger: (message) => messages.push(message),
    });
    expect((await client.getAccount()).credits).toBe(110);
    expect(messages.some((message) => message.includes('attempt'))).toBe(true);
    expect(messages.some((message) => message.includes('response'))).toBe(true);
    expect(messages.some((message) => message.includes('retry'))).toBe(true);
    expect(messages.join('\n')).not.toContain('aa-sandbox-unit0000000000000000000000000000');
    expect(messages.join('\n')).not.toContain('"down"');
  });

  it('logs delays in whole milliseconds', async () => {
    const messages: string[] = [];
    const { client } = scripted(
      [
        {
          status: 429,
          body: { status: 'rate_limit_exceeded', message: 'slow down' },
          headers: { 'retry-after': '3' },
        },
        { body: ACCOUNT },
      ],
      { maxRetries: 1, logger: (message) => messages.push(message) },
      () => ({ random: () => 0.1234 }),
    );
    expect((await client.getAccount()).credits).toBe(110);
    const retry = messages.find((message) => message.startsWith('retry'));
    expect(retry).toContain('in 3123 ms');
    expect(retry).not.toMatch(/\d+\.\d+ ms/u);
  });

  it('catches and drops an exception thrown by the logger', async () => {
    const { client } = scripted([{ body: ACCOUNT }], {
      logger: () => {
        throw new Error('logger failed');
      },
    });
    await expect(client.getAccount()).resolves.toMatchObject({ credits: 110 });
  });

  it('drops an async logger rejection without an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const { client } = scripted([{ body: ACCOUNT }], {
        logger: async () => {
          throw new Error('logger failed');
        },
      });
      await expect(client.getAccount()).resolves.toMatchObject({ credits: 110 });
      logMessage(async () => {
        throw new Error('logger failed');
      }, 'direct');
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  it('keeps a created search and its key when the logger throws', async () => {
    let calls = 0;
    const { client } = scripted(
      [{ body: { id: '9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba', status: 'success', queries: [] } }],
      {
        logger: () => {
          calls += 1;
          throw new Error('logger failed');
        },
      },
    );
    const search = await client.performSearch('x');
    expect(calls).toBeGreaterThan(0);
    expect(search.id).toBe('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba');
    expect(search.meta?.idempotencyKey).toBe('key-1');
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
