import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript6';
import { describe, expect, it } from 'vitest';
import {
  DecodeError,
  decodeAccount,
  decodeFieldErrors,
  decodePage,
  decodeSearch,
} from '../../src/internal/decode.ts';

import { decodeWebhook } from '../../src/internal/webhook-decode.ts';
import {
  Account,
  type Coordinates,
  type FieldError,
  Query,
  type RateLimit,
  type ResponseMeta,
  Result,
  Search,
  SearchPage,
  SearchSummary,
  WebhookEvent,
} from '../../src/models.ts';
import { CORPUS_PRESENT, CORPUS_SKIP_MESSAGE } from '../conformance/corpus.ts';

interface ManifestType {
  readonly kind: string;
  readonly name?: string;
}

interface ManifestField {
  readonly concept: string;
  readonly missing?: unknown;
  readonly type?: ManifestType;
  readonly optional?: boolean;
  readonly wireNullable?: boolean;
  readonly modelNullable?: boolean;
}

interface ManifestModel {
  readonly fields: readonly ManifestField[];
}

const manifest = (
  CORPUS_PRESENT
    ? JSON.parse(
        readFileSync(new URL('../../conformance/spec/models.json', import.meta.url), 'utf8'),
      )
    : { models: {} }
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
const result = new Result({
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
const query = new Query({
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
const search = new Search(searchFields, [query], true, null);
const summary = new SearchSummary(searchFields, []);

const MODELS: Readonly<Record<string, object>> = {
  Search: search,
  SearchSummary: summary,
  SearchPage: new SearchPage([summary], 0, 1, META),
  Query: query,
  Result: result,
  Account: new Account(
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
  WebhookEvent: new WebhookEvent('', 'v1.1', null, null, search),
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
  WebhookEvent: decodeWebhook(new TextEncoder().encode('{"event_id":"id","id":"id"}')),
};

function expectedMissing(missing: unknown): unknown {
  return missing === '1970-01-01T00:00:00Z' ? new Date(0) : missing;
}

interface DefaultExpectation {
  readonly label: string;
  readonly actual: unknown;
  readonly expected: unknown;
}

function manifestDefaultExpectations(
  modelName: string,
  actual: Readonly<Record<string, unknown>>,
): DefaultExpectation[] {
  const expectations: DefaultExpectation[] = [];
  for (const field of manifest.models[modelName]?.fields ?? []) {
    if (field.missing === 'error' || field.missing === 'malformed') {
      continue;
    }
    if (modelName === 'WebhookEvent' && field.concept === 'search') {
      const searchRecord = actual['search'] as Readonly<Record<string, unknown>>;
      for (const searchField of manifest.models['Search']?.fields ?? []) {
        if (searchField.missing === 'error') {
          expectations.push({
            label: 'WebhookEvent.search.id',
            actual: searchRecord[searchField.concept],
            expected: 'id',
          });
          continue;
        }
        expectations.push({
          label: `WebhookEvent.search.${searchField.concept}`,
          actual: searchRecord[searchField.concept],
          expected: expectedMissing(searchField.missing),
        });
      }
      continue;
    }
    const expected = expectedMissing(field.missing);
    expectations.push({
      label: `${modelName}.${field.concept}`,
      actual: actual[field.concept],
      expected,
    });
  }
  return expectations;
}

const HELPER_GETTERS = new Set(['isComplete', 'isSuccess']);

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
  it(
    CORPUS_PRESENT
      ? 'checks the model manifest against src/models.ts'
      : `checks the model manifest: ${CORPUS_SKIP_MESSAGE}`,
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
      expect(CORPUS_PRESENT).toBe(true);
    },
  );
  if (!CORPUS_PRESENT) {
    return;
  }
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

  it('leaves meta out of JSON.stringify on Search, Account and SearchPage', () => {
    const values: readonly (readonly [string, { readonly meta: ResponseMeta | null }])[] = [
      ['Search', decodeSearch({ id: 'id' }, META)],
      ['Account', decodeAccount({ id: 'id' }, META)],
      ['SearchPage', decodePage({ results: [{ id: 'id' }] }, META)],
    ];
    for (const [name, value] of values) {
      expect(value.meta, name).toEqual(META);
      expect(Object.keys(value), name).not.toContain('meta');
      expect(JSON.parse(JSON.stringify(value)) as Record<string, unknown>, name).not.toHaveProperty(
        'meta',
      );
    }
  });

  for (const [name, instance] of Object.entries(DEFAULT_MODELS)) {
    it(`${name} decodes missing fields to the manifest defaults`, () => {
      expect(instance, name).toBeDefined();
      for (const { label, actual, expected } of manifestDefaultExpectations(
        name,
        instance as Readonly<Record<string, unknown>>,
      )) {
        expect(actual, label).toEqual(expected);
      }
    });
  }

  it('keeps manifest nullability consistent with the missing defaults', () => {
    for (const [name, model] of Object.entries(manifest.models)) {
      for (const field of model.fields) {
        if (field.missing === undefined || field.missing === 'derived') {
          continue;
        }
        if (field.missing === 'error' || typeof field.missing === 'string') {
          expect(field.modelNullable === true, `${name}.${field.concept}`).toBe(false);
        } else {
          expect(field.modelNullable === true, `${name}.${field.concept}`).toBe(
            field.missing === null,
          );
        }
      }
    }
  });

  it('declares every manifest field with the manifest type, nullability and optionality', () => {
    const modelsFile = fileURLToPath(new URL('../../src/models.ts', import.meta.url));
    const program = ts.createProgram([modelsFile], {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      allowImportingTsExtensions: true,
      types: [],
      lib: ['lib.es2023.d.ts'],
      skipLibCheck: true,
    });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(modelsFile);
    expect(source).toBeDefined();
    if (source === undefined) {
      return;
    }
    const declarations = new Map<string, ts.InterfaceDeclaration | ts.ClassDeclaration>();
    for (const statement of source.statements) {
      if (ts.isInterfaceDeclaration(statement) || ts.isClassDeclaration(statement)) {
        if (statement.name !== undefined) {
          declarations.set(statement.name.text, statement);
        }
      }
    }
    const includesNull = (type: ts.Type): boolean => {
      if ((type.flags & ts.TypeFlags.Null) !== 0) {
        return true;
      }
      return type.isUnion() && type.types.some((part) => includesNull(part));
    };
    const typeMatches = (text: string, expected: ManifestType | undefined): boolean => {
      if (expected === undefined) {
        return true;
      }
      switch (expected.kind) {
        case 'string':
          return text.split('|').some((part) => part.trim() === 'string');
        case 'enum':
          return expected.name !== undefined && text.includes(expected.name);
        case 'boolean':
          return text.includes('boolean');
        case 'integer':
        case 'number':
          return text.includes('number');
        case 'datetime':
          return text.includes('Date');
        case 'list':
          return text.includes('[]') || text.includes('ReadonlyArray');
        case 'model':
          return expected.name !== undefined && text.includes(expected.name);
        default:
          return true;
      }
    };
    for (const [name, model] of Object.entries(manifest.models)) {
      const declaration = declarations.get(name);
      expect(declaration, name).toBeDefined();
      if (declaration === undefined) {
        continue;
      }
      const properties = new Map<
        string,
        ts.PropertySignature | ts.PropertyDeclaration | ts.GetAccessorDeclaration
      >();
      for (const member of declaration.members) {
        const isField =
          ts.isPropertySignature(member) ||
          ts.isPropertyDeclaration(member) ||
          ts.isGetAccessorDeclaration(member);
        if (isField && member.name !== undefined && ts.isIdentifier(member.name)) {
          properties.set(member.name.text, member);
        }
      }
      for (const field of model.fields) {
        const property = properties.get(field.concept);
        expect(property, `${name}.${field.concept}`).toBeDefined();
        if (property === undefined) {
          continue;
        }
        const optional =
          (ts.isPropertySignature(property) || ts.isPropertyDeclaration(property)) &&
          property.questionToken !== undefined;
        expect(optional, `${name}.${field.concept} optional`).toBe(field.optional === true);
        const type =
          property.type === undefined
            ? checker.getTypeAtLocation(property)
            : checker.getTypeFromTypeNode(property.type);
        expect(includesNull(type), `${name}.${field.concept} nullable`).toBe(
          field.modelNullable === true,
        );
        const typeText =
          property.type === undefined ? checker.typeToString(type) : property.type.getText(source);
        expect(typeMatches(typeText, field.type), `${name}.${field.concept} type ${typeText}`).toBe(
          true,
        );
      }
    }
  });

  it('decodes coordinates only when both latitude and longitude are finite numbers', () => {
    const coordinates = decodeSearch(
      { id: 'x', latitude: 51.5, longitude: -0.1 },
      null,
    ).coordinates;
    expect(coordinates).toEqual({ latitude: 51.5, longitude: -0.1 });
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

  it('has no missing defaults for coordinates and rate limits, and only replayed for metadata', () => {
    for (const name of ['Coordinates', 'RateLimit']) {
      expect(
        manifest.models[name]?.fields.every((field) => field.missing === undefined),
        name,
      ).toBe(true);
    }
    expect(
      manifest.models['ResponseMeta']?.fields
        .filter((field) => field.missing !== undefined)
        .map((field) => [field.concept, field.missing]),
    ).toEqual([['replayed', false]]);
  });
});
