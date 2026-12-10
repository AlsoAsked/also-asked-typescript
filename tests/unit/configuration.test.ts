import { describe, expect, it } from 'vitest';
import { AlsoAskedClient, ConfigurationError } from '../../src/index.ts';
import { scripted } from './support.ts';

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

  it('leaves the client usable after close', async () => {
    const { client } = scripted([{ body: { id: 'x', credits: 1 } }]);
    client.close();
    client.close();
    expect((await client.getAccount()).credits).toBe(1);
  });
});
