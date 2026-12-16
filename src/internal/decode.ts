import type {
  Coordinates,
  FieldError,
  Query,
  ResponseMeta,
  Result,
  SearchSummary,
} from '../models.ts';
import {
  AccountModel,
  QueryModel,
  ResultModel,
  type SearchFields,
  SearchModel,
  SearchPageModel,
  SearchSummaryModel,
} from './model-classes.ts';

export type JsonObject = Readonly<Record<string, unknown>>;

/** A complete body that doesn't decode to the model the call needs. */
export class DecodeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DecodeError';
  }
}

const EPOCH = new Date(0);

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asOptionalText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

const INT32_MIN = -2_147_483_648;
const INT32_LIMIT = 2_147_483_648;
const INT64_MIN = -(2 ** 63);
const INT64_LIMIT = 2 ** 63;

/**
 * Reads an integral JSON number in a model field's declared range. A wrong type, a fraction or a value outside
 * the range decodes like a missing field (CONTRACT.md, "Responses" and "Decoding").
 *
 * @param value - The wire value.
 * @param min - The lowest accepted value, inclusive.
 * @param limit - One past the highest accepted value.
 * @returns The integer, or null for anything else.
 */
function asIntegerInRange(value: unknown, min: number, limit: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value < limit
    ? value
    : null;
}

/** An int32 field: fractional, wrong-typed and out-of-range values decode like a missing field. */
function asInt32(value: unknown): number | null {
  return asIntegerInRange(value, INT32_MIN, INT32_LIMIT);
}

/** An int64 field: fractional, wrong-typed and out-of-range values decode like a missing field. */
function asInt64(value: unknown): number | null {
  return asIntegerInRange(value, INT64_MIN, INT64_LIMIT);
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function asList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? (value as readonly unknown[]) : [];
}

const ENDS_WITH_OFFSET = /(?:[Zz]|[+-][0-9]{2}:?[0-9]{2})$/u;

/**
 * Reads a wire timestamp with the standard RFC 3339 / ISO 8601 parser, requiring an offset so a zone-less or
 * date-only value isn't read as local time (CONTRACT.md, "Responses").
 *
 * @param value - The wire value.
 * @returns The time, or null for anything else, which decodes as if the field were missing.
 */
function asDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !ENDS_WITH_OFFSET.test(value)) {
    return null;
  }
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time);
}

function decodeResult(wire: unknown): Result {
  const data = isObject(wire) ? wire : {};
  return new ResultModel({
    question: asText(data['question']),
    position: asList(data['position']).map((item) => asInt32(item) ?? 0),
    answerExcerpt: asOptionalText(data['answer_excerpt']),
    answerHref: asOptionalText(data['answer_href']),
    answerPageTitle: asOptionalText(data['answer_page_title']),
    aiOverview: asBoolean(data['ai_overview']) === true,
    aiOverviewHrefs: asList(data['ai_overview_hrefs']).map((item) => asText(item)),
    aiOverviewPageTitles: asList(data['ai_overview_page_titles']).map((item) => asText(item)),
    results: asList(data['results']).map(decodeResult),
  });
}

function decodeQuery(wire: unknown): Query {
  const data = isObject(wire) ? wire : {};
  return new QueryModel({
    term: asText(data['term']),
    status: asText(data['status']),
    languageFallback: asBoolean(data['language_fallback']),
    regionFallback: asBoolean(data['region_fallback']),
    results: asList(data['results']).map(decodeResult),
  });
}

function decodeCoordinates(data: JsonObject): Coordinates | null {
  const latitude = asNumber(data['latitude']);
  const longitude = asNumber(data['longitude']);
  return latitude === null || longitude === null ? null : { latitude, longitude };
}

function searchFields(data: JsonObject, id: string): SearchFields {
  return {
    id,
    language: asOptionalText(data['language']),
    region: asOptionalText(data['region']),
    coordinates: decodeCoordinates(data),
    status: asOptionalText(data['status']),
    deleted: asBoolean(data['deleted']) === true,
    depth: asInt32(data['depth']),
    cached: asBoolean(data['cached']),
    // A 2xx never fails on a missing field other than `id` (CONTRACT.md, Responses and Decoding): a missing
    // date decodes to the epoch, and a missing count to zero.
    createdAt: asDate(data['created_at']) ?? EPOCH,
    updatedAt: asDate(data['updated_at']) ?? EPOCH,
    cachedAt: asDate(data['cached_at']),
  };
}

export function requireObject(wire: unknown): JsonObject {
  if (!isObject(wire)) {
    throw new DecodeError(`body is a JSON ${wire === null ? 'null' : typeof wire}, not an object`);
  }
  return wire;
}

/**
 * Decodes a search, keeping whether `queries` arrived null for `isComplete`.
 *
 * @param wire - The decoded JSON.
 * @param meta - The response metadata to attach.
 * @returns The search.
 */
export function decodeSearch(wire: unknown, meta: ResponseMeta | null): SearchModel {
  const data = requireObject(wire);
  const id = data['id'];
  if (typeof id !== 'string') {
    throw new DecodeError('response has no search id');
  }
  return new SearchModel(
    searchFields(data, id),
    asList(data['queries']).map(decodeQuery),
    data['queries'] !== null && data['queries'] !== undefined,
    meta,
  );
}

function decodeSearchSummary(wire: unknown): SearchSummary {
  const data = isObject(wire) ? wire : {};
  const id = data['id'];
  if (typeof id !== 'string') {
    throw new DecodeError('response has no search id');
  }
  return new SearchSummaryModel(
    searchFields(data, id),
    asList(data['terms']).map((item) => asText(item)),
  );
}

/**
 * Decodes the account.
 *
 * @param wire - The decoded JSON.
 * @param meta - The response metadata to attach.
 * @returns The account.
 */
export function decodeAccount(wire: unknown, meta: ResponseMeta): AccountModel {
  const data = requireObject(wire);
  const id = data['id'];
  if (typeof id !== 'string') {
    throw new DecodeError('response has no account id');
  }
  return new AccountModel(
    {
      id,
      name: asText(data['name']),
      email: asText(data['email']),
      planType: asText(data['plan_type']),
      // Zero and the epoch are the contract's values for a missing field (CONTRACT.md, Decoding).
      credits: asInt64(data['credits']) ?? 0,
      planCredits: asInt64(data['web_credits']) ?? 0,
      payAsYouGoCredits: asInt64(data['api_credits']) ?? 0,
      creditsResetAt: asDate(data['credits_reset_at']) ?? EPOCH,
      registeredAt: asDate(data['registered_at']) ?? EPOCH,
    },
    meta,
  );
}

/**
 * Decodes one page of the search history.
 *
 * @param wire - The decoded JSON.
 * @param meta - The response metadata to attach.
 * @returns The page.
 */
export function decodePage(wire: unknown, meta: ResponseMeta): SearchPageModel {
  const data = requireObject(wire);
  return new SearchPageModel(
    asList(data['results']).map(decodeSearchSummary),
    asInt64(data['total']) ?? 0,
    asInt64(data['page']) ?? 0,
    meta,
  );
}

/**
 * Decodes a validation error's `errors` array.
 *
 * @param wire - The body's `errors` value.
 * @returns The field errors; empty when the body lists none.
 */
export function decodeFieldErrors(wire: unknown): readonly FieldError[] {
  return asList(wire).map((item) => {
    const data = isObject(item) ? item : {};
    return { field: asOptionalText(data['field']), message: asText(data['message']) };
  });
}

/**
 * Parses a response body's JSON.
 *
 * @param body - The body's bytes.
 * @returns The decoded value.
 */
export function parseJson(body: Uint8Array): unknown {
  if (body.length === 0) {
    throw new DecodeError('empty body');
  }
  try {
    // `ignoreBOM` keeps a leading byte order mark, which then fails the parse: a body that starts with one isn't
    // JSON text (CONTRACT.md, "Responses" and "Webhooks").
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new DecodeError(
      `body isn't JSON: ${error instanceof Error ? error.message : 'invalid'}`,
      {
        cause: error,
      },
    );
  }
}

/** The `status` of an error body, when it is a string, and the body when it is an object. */
export interface TypedBody {
  readonly type: string | null;
  readonly object: JsonObject | null;
}

/**
 * Reads the `status` of a typed error body, and the decoded object.
 *
 * @param body - The response body.
 * @returns The type, null when the body isn't an object with a string `status`, and the object.
 */
export function typedBody(body: Uint8Array): TypedBody {
  try {
    const wire = parseJson(body);
    if (!isObject(wire)) {
      return { type: null, object: null };
    }
    return { type: typeof wire['status'] === 'string' ? wire['status'] : null, object: wire };
  } catch {
    return { type: null, object: null };
  }
}
