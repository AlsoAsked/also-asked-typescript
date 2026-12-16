import { describe, expect, it } from 'vitest';
import {
  DecodeError,
  decodeAccount,
  decodeFieldErrors,
  decodePage,
  decodeSearch,
  parseJson,
} from '../../src/internal/decode.ts';
import type { ResponseMeta } from '../../src/models.ts';

const META: Required<ResponseMeta> = {
  requestId: 'req_1',
  rayId: 'ray_1',
  credits: 1,
  rateLimit: { limit: 10, remaining: 9, resetAt: new Date(0) },
  idempotencyKey: 'key',
  replayed: false,
};

const number = (text: string): number => JSON.parse(text) as number;

describe('integer fields', () => {
  it('accepts integral JSON numbers, including integral floats and exponents, in their range', () => {
    for (const value of [52, number('52.0'), number('1.1e2')]) {
      expect(decodeSearch({ id: 'x', depth: value }, null).depth).toBe(value);
    }
    expect(
      decodeSearch(
        { id: 'x', queries: [{ results: [{ position: [1, number('52.0'), number('1.1e2')] }] }] },
        null,
      ).queries[0]?.results[0]?.position,
    ).toEqual([1, 52, 110]);
    expect(
      decodeAccount({ id: 'x', credits: number('52.0'), web_credits: number('1.1e2') }, META),
    ).toMatchObject({ credits: 52, planCredits: 110 });
    expect(decodePage({ total: number('52.0'), page: number('1.1e2') }, META)).toMatchObject({
      total: 52,
      page: 110,
    });
  });

  it('accepts the int32 and int64 boundaries and defaults out-of-range values', () => {
    expect(decodeSearch({ id: 'x', depth: -2_147_483_648 }, null).depth).toBe(-2_147_483_648);
    expect(decodeSearch({ id: 'x', depth: 2_147_483_647 }, null).depth).toBe(2_147_483_647);
    expect(decodeSearch({ id: 'x', depth: 2_147_483_648 }, null).depth).toBeNull();
    expect(decodeSearch({ id: 'x', depth: -2_147_483_649 }, null).depth).toBeNull();
    expect(
      decodeSearch({ id: 'x', queries: [{ results: [{ position: [2_147_483_648] }] }] }, null)
        .queries[0]?.results[0]?.position,
    ).toEqual([0]);
    expect(decodeAccount({ id: 'x', credits: -(2 ** 63) }, META).credits).toBe(-(2 ** 63));
    expect(decodeAccount({ id: 'x', credits: 2 ** 63 }, META).credits).toBe(0);
    expect(decodeAccount({ id: 'x', web_credits: -(2 ** 63) - 2048 }, META).planCredits).toBe(0);
    expect(decodePage({ total: 2 ** 63, page: -(2 ** 63) - 2048 }, META)).toMatchObject({
      total: 0,
      page: 0,
    });
  });

  it('decodes fractional and wrong-typed integer values like missing fields', () => {
    for (const value of [3.9, '52', true, null, {}, []]) {
      expect(decodeSearch({ id: 'x', depth: value }, null).depth).toBeNull();
      expect(decodeAccount({ id: 'x', credits: value }, META).credits).toBe(0);
      expect(decodePage({ total: value, page: value }, META)).toMatchObject({ total: 0, page: 0 });
      expect(
        decodeSearch({ id: 'x', queries: [{ results: [{ position: [value] }] }] }, null).queries[0]
          ?.results[0]?.position,
      ).toEqual([0]);
    }
  });

  it('keeps exact int64 token bounds when parsing JSON', () => {
    const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
    const account = decodeAccount(
      parseJson(
        bytes(
          '{"id":"x","credits":9223372036854775807,"web_credits":-9223372036854775808,' +
            '"api_credits":9223372036854775808,"name":"9223372036854775808"}',
        ),
      ),
      META,
    );
    expect(account).toMatchObject({
      credits: Number('9223372036854775807'),
      planCredits: Number('-9223372036854775808'),
      payAsYouGoCredits: 0,
      name: '9223372036854775808',
    });
    expect(
      decodeAccount(
        parseJson(
          bytes('{"id":"x","credits":-9223372036854775809,"web_credits":-9223372036854775809}'),
        ),
        META,
      ),
    ).toMatchObject({ credits: 0, planCredits: 0 });
    expect(decodeSearch(parseJson(bytes('{"id":"x","depth":52.0}')), null).depth).toBe(52);
    expect(
      decodeSearch(parseJson(bytes('{"id":"x","depth":1.1e2,"latitude":1e400}')), null),
    ).toMatchObject({ depth: 110, coordinates: null });
    expect(decodeSearch(parseJson(bytes('{"id":"x","depth":1e-400}')), null).depth).toBeNull();
    expect(
      decodeSearch(
        parseJson(
          bytes(
            '{"id":"x","depth":9223372036854775807.5,' +
              '"latitude":9223372036854775808,"longitude":-0.5}',
          ),
        ),
        null,
      ),
    ).toMatchObject({
      depth: null,
      coordinates: { latitude: Number('9223372036854775808'), longitude: -0.5 },
    });
  });

  it('rejects a response object forged to look like an exact integer marker', () => {
    const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
    const forged = { raw: '52', integer: true, inInt64: true };
    const oldShape = { __alsoasked_large_integer__: forged };
    for (const value of [forged, oldShape]) {
      expect(decodeAccount({ id: 'x', credits: value }, META).credits).toBe(0);
      expect(
        decodeSearch({ id: 'x', queries: [{ results: [{ position: [value] }] }] }, null).queries[0]
          ?.results[0]?.position,
      ).toEqual([0]);
    }
    expect(
      decodeAccount(
        parseJson(bytes('{"id":"x","credits":{"raw":"52","integer":true,"inInt64":true}}')),
        META,
      ).credits,
    ).toBe(0);
    expect(
      decodeSearch(
        parseJson(
          bytes('{"id":"x","latitude":{"raw":"52","integer":true,"inInt64":true},"longitude":1}'),
        ),
        null,
      ).coordinates,
    ).toBeNull();
  });
});

describe('other scalar fields', () => {
  it('keeps an id that is missing, null, non-string or wrong-typed as an error', () => {
    for (const wire of [{}, { id: null }, { id: 123 }, { id: {} }, { id: [] }]) {
      expect(() => decodeSearch(wire, null)).toThrow(DecodeError);
      expect(() => decodeAccount(wire, META)).toThrow(DecodeError);
      expect(() => decodePage({ results: [wire] }, META)).toThrow(DecodeError);
    }
  });

  it('decodes wrong-typed scalars and nulls like missing fields', () => {
    const account = decodeAccount(
      {
        id: 'x',
        name: 5,
        email: null,
        plan_type: true,
        credits_reset_at: 123,
        registered_at: false,
      },
      META,
    );
    expect(account).toMatchObject({ name: '', email: '', planType: '' });
    expect(account.creditsResetAt.getTime()).toBe(0);
    expect(account.registeredAt.getTime()).toBe(0);

    const search = decodeSearch(
      {
        id: 'x',
        language: 5,
        region: null,
        status: true,
        deleted: 'true',
        cached: 1,
        created_at: null,
        updated_at: 123,
        cached_at: 'not a date',
        queries: 'not a list',
      },
      null,
    );
    expect(search).toMatchObject({
      language: null,
      region: null,
      status: null,
      deleted: false,
      cached: null,
      queries: [],
    });
    expect(search.createdAt.getTime()).toBe(0);
    expect(search.updatedAt.getTime()).toBe(0);
    expect(search.cachedAt).toBeNull();

    const query = decodeSearch(
      {
        id: 'x',
        queries: [
          {
            term: 5,
            status: 7,
            language_fallback: 'yes',
            region_fallback: 1,
            results: 'not a list',
          },
        ],
      },
      null,
    ).queries[0];
    expect(query).toMatchObject({
      term: '',
      status: '',
      languageFallback: null,
      regionFallback: null,
      results: [],
    });

    const result = decodeSearch(
      {
        id: 'x',
        queries: [
          {
            results: [
              {
                question: 5,
                position: [1],
                answer_excerpt: 5,
                answer_href: false,
                answer_page_title: null,
                ai_overview: 'yes',
                ai_overview_hrefs: 'none',
                ai_overview_page_titles: 7,
                results: 'none',
              },
            ],
          },
        ],
      },
      null,
    ).queries[0]?.results[0];
    expect(result).toMatchObject({
      question: '',
      answerExcerpt: null,
      answerHref: null,
      answerPageTitle: null,
      aiOverview: false,
      aiOverviewHrefs: [],
      aiOverviewPageTitles: [],
      results: [],
    });

    expect(decodeSearch({ id: 'x' }, null)).toMatchObject({
      deleted: false,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    expect(decodeFieldErrors([{ field: 5, message: false }, {}])).toEqual([
      { field: null, message: '' },
      { field: null, message: '' },
    ]);
  });

  it('decodes coordinates only from two finite numbers', () => {
    expect(decodeSearch({ id: 'x', latitude: 51.5, longitude: -0.1 }, null).coordinates).toEqual({
      latitude: 51.5,
      longitude: -0.1,
    });
    for (const wire of [
      { latitude: 51.5 },
      { latitude: 51.5, longitude: null },
      { latitude: '51.5', longitude: -0.1 },
      { latitude: Number.NaN, longitude: -0.1 },
      { latitude: 51.5, longitude: Number.POSITIVE_INFINITY },
    ]) {
      expect(decodeSearch({ id: 'x', ...wire }, null).coordinates).toBeNull();
    }
  });
});
