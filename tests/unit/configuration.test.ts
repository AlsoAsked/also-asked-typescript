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

  it('leaves the client usable after close', async () => {
    const { client } = scripted([{ body: { id: 'x', credits: 1 } }]);
    client.close();
    client.close();
    expect((await client.getAccount()).credits).toBe(1);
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
