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

function asInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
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

const RFC3339 =
  /^(?<year>[0-9]{4})-(?<month>[0-9]{2})-(?<day>[0-9]{2})[Tt](?<hour>[0-9]{2}):(?<minute>[0-9]{2}):(?<second>[0-9]{2})(?:\.(?<fraction>[0-9]+))?(?:[Zz]|(?<sign>[+-])(?<offsetHours>[0-9]{2}):(?<offsetMinutes>[0-9]{2}))$/u;
const MILLISECONDS_PER_MINUTE = 60_000;

/**
 * Reads a wire timestamp: only an RFC 3339 date-time with `Z` or a numeric offset that names a real date and
 * time, converted to UTC with its fraction truncated to milliseconds (CONTRACT.md, "Responses"). `Date.parse`
 * would read a zone-less value as local time and accept a date alone, so the form is matched first.
 *
 * @param value - The wire value.
 * @returns The time, or null for anything else, which decodes as if the field were missing.
 */
function asDate(value: unknown): Date | null {
  const parts = typeof value === 'string' ? RFC3339.exec(value)?.groups : undefined;
  if (parts === undefined) {
    return null;
  }
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = [
    parts['year'],
    parts['month'],
    parts['day'],
    parts['hour'],
    parts['minute'],
    parts['second'],
  ].map(Number);
  const millis = Number((parts['fraction'] ?? '').slice(0, 3).padEnd(3, '0'));
  const sign = parts['sign'];
  const offsetHours = Number(parts['offsetHours'] ?? 0);
  const offsetMinutesPart = Number(parts['offsetMinutes'] ?? 0);
  if (
    year < 1 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHours > 23 ||
    offsetMinutesPart > 59
  ) {
    return null;
  }
  const offsetMinutes =
    sign === undefined ? 0 : (sign === '-' ? -1 : 1) * (offsetHours * 60 + offsetMinutesPart);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millis);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const utc = new Date(date.getTime() - offsetMinutes * MILLISECONDS_PER_MINUTE);
  const utcYear = utc.getUTCFullYear();
  // The offset conversion must stay within years 0001 through 9999 (CONTRACT.md, "Responses").
  return utcYear < 1 || utcYear > 9999 ? null : utc;
}

function decodeResult(wire: unknown): Result {
  const data = isObject(wire) ? wire : {};
  return new ResultModel({
    question: asText(data['question']),
    position: asList(data['position']).map((item) => asInteger(item) ?? 0),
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
    depth: asInteger(data['depth']),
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
      credits: asInteger(data['credits']) ?? 0,
      planCredits: asInteger(data['web_credits']) ?? 0,
      payAsYouGoCredits: asInteger(data['api_credits']) ?? 0,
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
    asInteger(data['total']) ?? 0,
    asInteger(data['page']) ?? 0,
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
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body),
    ) as unknown;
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
