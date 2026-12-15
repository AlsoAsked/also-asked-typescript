import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DecodeError,
  decodeAccount,
  decodeFieldErrors,
  decodePage,
  decodeSearch,
} from '../../src/internal/decode.ts';
import {
  AccountModel,
  QueryModel,
  ResultModel,
  SearchModel,
  SearchPageModel,
  SearchSummaryModel,
  WebhookEventModel,
} from '../../src/internal/model-classes.ts';
import type { Coordinates, FieldError, RateLimit, ResponseMeta } from '../../src/models.ts';

interface ManifestField {
  readonly concept: string;
  readonly missing?: unknown;
}

interface ManifestModel {
  readonly fields: readonly ManifestField[];
}

const manifest = JSON.parse(
  readFileSync(new URL('../../conformance/spec/models.json', import.meta.url), 'utf8'),
) as { readonly models: Readonly<Record<string, ManifestModel>> };

const RATE_LIMIT = {
  limit: 0,
  remaining: 0,
  resetAt: new Date(0),
} satisfies Required<RateLimit>;
const META = {
  requestId: '',
  rayId: '',
  credits: 0,
  rateLimit: RATE_LIMIT,
  idempotencyKey: '',
  replayed: false,
} satisfies Required<ResponseMeta>;
const FIELD_ERROR = { field: null, message: '' } satisfies Required<FieldError>;
const COORDINATES = { latitude: 0, longitude: 0 } satisfies Required<Coordinates>;
const result = new ResultModel({
  question: '',
  position: [],
  answerExcerpt: null,
  answerHref: null,
  answerPageTitle: null,
  aiOverview: false,
  aiOverviewHrefs: [],
  aiOverviewPageTitles: [],
  results: [],
});
const query = new QueryModel({
  term: '',
  status: 'success',
  languageFallback: null,
  regionFallback: null,
  results: [result],
});
const searchFields = {
  id: '',
  language: null,
  region: null,
  coordinates: null,
  status: null,
  deleted: false,
  depth: null,
  cached: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  cachedAt: null,
} as const;
const search = new SearchModel(searchFields, [query], true, null);
const summary = new SearchSummaryModel(searchFields, []);

const MODELS: Readonly<Record<string, object>> = {
  Search: search,
  SearchSummary: summary,
  SearchPage: new SearchPageModel([summary], 0, 1, META),
  Query: query,
  Result: result,
  Account: new AccountModel(
    {
      id: '',
      name: '',
      email: '',
      planType: 'free',
      credits: 0,
      planCredits: 0,
      payAsYouGoCredits: 0,
      creditsResetAt: new Date(0),
      registeredAt: new Date(0),
    },
    META,
  ),
  FieldError: FIELD_ERROR,
  WebhookEvent: new WebhookEventModel({
    eventId: null,
    format: 'v1',
    type: null,
    environment: null,
    search,
  }),
  Coordinates: COORDINATES,
  RateLimit: RATE_LIMIT,
  ResponseMeta: META,
};

const searchDefaults = decodeSearch({ id: 'id' }, null);
const pageDefaults = decodePage({}, META);
const summaryDefaults = decodePage({ results: [{ id: 'id' }] }, META).results[0];
const queryDefaults = decodeSearch({ id: 'id', queries: [{}] }, null).queries[0];
const resultDefaults = decodeSearch({ id: 'id', queries: [{ results: [{}] }] }, null).queries[0]
  ?.results[0];
const DEFAULT_MODELS: Readonly<Record<string, object | undefined>> = {
  Search: searchDefaults,
  SearchSummary: summaryDefaults,
  SearchPage: pageDefaults,
  Query: queryDefaults,
  Result: resultDefaults,
  Account: decodeAccount({ id: 'id' }, META),
  FieldError: decodeFieldErrors([{}])[0],
};

function expectedMissing(missing: unknown): unknown {
  return missing === '1970-01-01T00:00:00Z' ? new Date(0) : missing;
}

const HELPER_GETTERS = new Set(['isDeleted', 'isComplete', 'isSuccess']);

function publicFields(instance: object): string[] {
  const names = new Set(Object.keys(instance));
  for (
    let prototype = Object.getPrototypeOf(instance);
    prototype !== null && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (name === 'constructor' || HELPER_GETTERS.has(name)) {
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      if (descriptor?.get !== undefined && descriptor.set === undefined) {
        names.add(name);
      }
    }
  }
  names.delete('meta');
  return [...names].sort();
}

describe('the model manifest', () => {
  it('has a test entry for every manifest model', () => {
    expect(Object.keys(MODELS).sort()).toEqual(Object.keys(manifest.models).sort());
  });

  for (const [name, instance] of Object.entries(MODELS)) {
    it(`${name} has exactly the manifest's fields`, () => {
      const expected = manifest.models[name]?.fields.map((field) => field.concept).sort();
      expect(publicFields(instance)).toEqual(expected);
    });
  }

  it('rejects a missing required id', () => {
    expect(() => decodeSearch({}, null)).toThrow(DecodeError);
    expect(() => decodeAccount({}, META)).toThrow(DecodeError);
    expect(() => decodePage({ results: [{}] }, META)).toThrow(DecodeError);
  });

  for (const [name, instance] of Object.entries(DEFAULT_MODELS)) {
    it(`${name} decodes missing fields to the manifest defaults`, () => {
      expect(instance, name).toBeDefined();
      const actual = instance as Readonly<Record<string, unknown>>;
      for (const field of manifest.models[name]?.fields ?? []) {
        if (field.missing === 'error') {
          continue;
        }
        expect(actual[field.concept], `${name}.${field.concept}`).toEqual(
          expectedMissing(field.missing),
        );
      }
    });
  }
});
