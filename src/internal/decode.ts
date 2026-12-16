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

/** An exact JSON number token whose value can't be represented faithfully as a JavaScript number. */
interface LargeInteger {
  readonly raw: string;
  readonly integer: boolean;
  readonly inInt64: boolean;
}

/** The marker objects parseJson() itself built; a server response can't forge one by its shape. */
const largeIntegerMarkers = new WeakSet<object>();

/** Recognises a marker object parseJson() substituted for a number token it must range-check exactly. */
function largeIntegerOf(value: unknown): LargeInteger | null {
  if (typeof value !== 'object' || value === null || !largeIntegerMarkers.has(value)) {
    return null;
  }
  if (!isObject(value)) {
    return null;
  }
  const raw = value['raw'];
  const integer = value['integer'];
  const inInt64 = value['inInt64'];
  if (typeof raw !== 'string' || typeof integer !== 'boolean' || typeof inInt64 !== 'boolean') {
    return null;
  }
  return { raw, integer, inInt64 };
}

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

/**
 * An int64 field. Tokens outside the safe-integer range arrive as exact markers from parseJson(); a plain number
 * uses the bounds where 2^63 is out of range, since the highest int64 value rounds to 2^63 as a JavaScript number.
 */
function asInt64(value: unknown): number | null {
  if (typeof value !== 'number') {
    const marker = largeIntegerOf(value);
    if (marker === null || !marker.integer || !marker.inInt64) {
      return null;
    }
    const number = Number(marker.raw);
    return Number.isFinite(number) && Number.isInteger(number) ? number : null;
  }
  return asIntegerInRange(value, INT64_MIN, INT64_LIMIT);
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const marker = largeIntegerOf(value);
  if (marker === null) {
    return null;
  }
  const number = Number(marker.raw);
  return Number.isFinite(number) ? number : null;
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

const JSON_NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/uy;
const INTEGER_TOKEN =
  /^(?<negative>-?)(?<int>0|[1-9][0-9]*)(?:\.(?<fraction>[0-9]+))?(?:[eE](?<exponent>[+-]?[0-9]+))?$/u;
const LEADING_ZEROS = /^0+/u;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const INT64_MAX_BIGINT = 9_223_372_036_854_775_807n;
const INT64_MIN_MAGNITUDE = 9_223_372_036_854_775_808n;

function largeIntegerMarker(token: string, integer: boolean, inInt64: boolean): LargeInteger {
  return { raw: token, integer, inInt64 };
}

/** The exact magnitude of a number token whose digits are non-zero, when it is mathematically an integer. */
function exactMagnitude(
  digits: string,
  fractionLength: number,
  exponent: number,
): { readonly integer: boolean; readonly magnitude: bigint | null } {
  const scale = exponent - fractionLength;
  if (scale < 0) {
    const needed = -scale;
    if (!Number.isFinite(needed) || needed > digits.length) {
      return { integer: false, magnitude: null };
    }
    const split = digits.length - needed;
    if (digits.slice(split) !== '0'.repeat(needed)) {
      return { integer: false, magnitude: null };
    }
    const trimmed = digits.slice(0, split);
    return {
      integer: true,
      magnitude: trimmed.length > 20 ? null : BigInt(trimmed),
    };
  }
  if (scale > 0) {
    if (digits.length + scale > 20) {
      return { integer: true, magnitude: null };
    }
    return { integer: true, magnitude: BigInt(`${digits}${'0'.repeat(scale)}`) };
  }
  return { integer: true, magnitude: digits.length > 20 ? null : BigInt(digits) };
}

/**
 * The replacement marker for a JSON number token whose exact integrality or int64 range a JavaScript number
 * can't preserve, or null to leave the token for JSON.parse().
 */
function largeIntegerReplacement(token: string): LargeInteger | null {
  const parts = INTEGER_TOKEN.exec(token)?.groups;
  if (parts === undefined) {
    return null;
  }
  const intPart = parts['int'] ?? '0';
  const fraction = parts['fraction'] ?? '';
  const digits = `${intPart}${fraction}`.replace(LEADING_ZEROS, '');
  if (digits === '') {
    return null;
  }
  const exponentText = parts['exponent'];
  const exponent = exponentText === undefined ? 0 : Number(exponentText);
  if (!Number.isFinite(exponent)) {
    if (exponentText?.startsWith('-') !== true) {
      return largeIntegerMarker(token, true, false);
    }
    return Number.isInteger(Number(token)) ? largeIntegerMarker(token, false, false) : null;
  }
  const { integer, magnitude } = exactMagnitude(digits, fraction.length, exponent);
  if (!integer) {
    return Number.isInteger(Number(token)) ? largeIntegerMarker(token, false, false) : null;
  }
  if (magnitude === null) {
    return largeIntegerMarker(token, true, false);
  }
  if (magnitude <= MAX_SAFE_BIGINT) {
    return null;
  }
  const negative = parts['negative'] === '-';
  const limit = negative ? INT64_MIN_MAGNITUDE : INT64_MAX_BIGINT;
  return largeIntegerMarker(token, true, magnitude <= limit);
}

/**
 * Replaces every JSON number token outside the range JavaScript represents exactly with a temporary placeholder,
 * leaving strings and ordinary numbers untouched so JSON.parse() can do the rest.
 */
function replaceLargeIntegerTokens(text: string): {
  readonly text: string;
  readonly replacements: ReadonlyMap<string, LargeInteger> | null;
} {
  let output: string[] | null = null;
  let replacements: Map<string, LargeInteger> | null = null;
  let nonce: string | null = null;
  let next = 0;
  let copied = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x22) {
      index += 1;
      while (index < text.length) {
        const current = text.charCodeAt(index);
        if (current === 0x5c) {
          index += 2;
          continue;
        }
        if (current === 0x22) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (code === 0x2d || (code >= 0x30 && code <= 0x39)) {
      JSON_NUMBER.lastIndex = index;
      const match = JSON_NUMBER.exec(text);
      if (match !== null) {
        const [token = ''] = match;
        const replacement = largeIntegerReplacement(token);
        if (replacement !== null) {
          nonce ??= `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
          const placeholder = `__alsoasked_large_integer_${nonce}_${String(next)}__`;
          next += 1;
          output ??= [];
          replacements ??= new Map();
          replacements.set(placeholder, replacement);
          output.push(text.slice(copied, index), JSON.stringify(placeholder));
          copied = index + token.length;
        }
        index += token.length;
        continue;
      }
    }
    index += 1;
  }
  if (output === null) {
    return { text, replacements: null };
  }
  output.push(text.slice(copied));
  return { text: output.join(''), replacements };
}

/** Turns the placeholders parseJson() left in a parsed value into marked marker objects. */
function materializeLargeIntegers(
  value: unknown,
  replacements: ReadonlyMap<string, LargeInteger>,
): unknown {
  if (typeof value === 'string') {
    const found = replacements.get(value);
    if (found === undefined) {
      return value;
    }
    const marker = largeIntegerMarker(found.raw, found.integer, found.inInt64);
    largeIntegerMarkers.add(marker);
    return marker;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const materialized = materializeLargeIntegers(item, replacements);
      if (materialized !== item) {
        value[index] = materialized;
      }
    }
    return value;
  }
  if (isObject(value)) {
    for (const key of Object.keys(value)) {
      const item = value[key];
      const materialized = materializeLargeIntegers(item, replacements);
      if (materialized !== item) {
        Reflect.set(value, key, materialized);
      }
    }
  }
  return value;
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
    const replaced = replaceLargeIntegerTokens(text);
    const parsed = JSON.parse(replaced.text) as unknown;
    return replaced.replacements === null
      ? parsed
      : materializeLargeIntegers(parsed, replaced.replacements);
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
