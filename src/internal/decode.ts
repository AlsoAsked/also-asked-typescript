import { WebhookFormat } from '../enums.ts';
import type {
  Coordinates,
  FieldError,
  Query,
  ResponseMeta,
  Result,
  SearchSummary,
  WebhookEvent,
} from '../models.ts';
import {
  AccountModel,
  QueryModel,
  ResultModel,
  type SearchFields,
  SearchModel,
  SearchPageModel,
  SearchSummaryModel,
  WebhookEventModel,
} from './model-classes.ts';

type JsonObject = Readonly<Record<string, unknown>>;

/** A complete body that doesn't decode to the model the call needs. */
export class DecodeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DecodeError';
  }
}

const EPOCH = new Date(0);

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asOptionalText(value: unknown): string | null {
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

function asList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? (value as readonly unknown[]) : [];
}

function asDate(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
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
    createdAt: asDate(data['created_at']) ?? EPOCH,
    updatedAt: asDate(data['updated_at']) ?? EPOCH,
    cachedAt: asDate(data['cached_at']),
  };
}

function requireObject(wire: unknown): JsonObject {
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
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
  } catch (error) {
    throw new DecodeError(
      `body isn't JSON: ${error instanceof Error ? error.message : 'invalid'}`,
      {
        cause: error,
      },
    );
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${(value as readonly unknown[]).map(canonical).join(',')}]`;
  }
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function childObjects(result: JsonObject): readonly JsonObject[] {
  return asList(result['results']).filter(isObject);
}

function descendantObjects(result: JsonObject): readonly JsonObject[] {
  return childObjects(result).flatMap((child) => [child, ...descendantObjects(child)]);
}

function withPositions(
  results: readonly JsonObject[],
  parent: readonly number[],
): readonly JsonObject[] {
  return results.map((result, index) => {
    const position = [...parent, index + 1];
    return { ...result, position, results: withPositions(childObjects(result), position) };
  });
}

function checkedResults(value: unknown, where: string): readonly JsonObject[] {
  if (value === null || value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new DecodeError(`${where} is not a list`);
  }
  return (value as readonly unknown[]).map((item, index) => {
    if (!isObject(item)) {
      throw new DecodeError(`${where}[${String(index)}] is not an object`);
    }
    checkedResults(item['results'], `${where}[${String(index)}].results`);
    return item;
  });
}

function v1Roots(results: readonly JsonObject[]): readonly JsonObject[] {
  const nested = new Set(results.flatMap(descendantObjects).map(canonical));
  return withPositions(
    results.filter((result) => !nested.has(canonical(result))),
    [],
  );
}

function normaliseV1(body: JsonObject): JsonObject {
  const queries = body['queries'];
  if (queries !== null && queries !== undefined && !Array.isArray(queries)) {
    throw new DecodeError('queries is not a list');
  }
  const normalised = ((queries ?? []) as readonly unknown[]).map((query, index) => {
    if (!isObject(query)) {
      throw new DecodeError(`queries[${String(index)}] is not an object`);
    }
    const roots = v1Roots(checkedResults(query['results'], `queries[${String(index)}].results`));
    return { ...query, status: roots.length > 0 ? 'success' : null, results: roots };
  });
  const wholeSuccess =
    body['status'] === 'success' &&
    normalised.length > 0 &&
    normalised.every((query) => query.status === 'success');
  let decoded: unknown = [];
  if (wholeSuccess) {
    decoded = normalised;
  } else if (queries === null || queries === undefined) {
    decoded = null;
  }
  return { ...body, queries: decoded };
}

/**
 * Decodes an authentic webhook body into its event envelope.
 *
 * @param raw - The webhook's raw body.
 * @returns The event.
 */
export function decodeWebhook(raw: Uint8Array): WebhookEvent {
  let body = requireObject(parseJson(raw));
  const isV1 = !('event_id' in body);
  if (isV1) {
    body = normaliseV1(body);
  }
  return new WebhookEventModel({
    eventId: isV1 ? null : asOptionalText(body['event_id']),
    format: isV1 ? WebhookFormat.V1 : WebhookFormat.V1_1,
    type: isV1 ? null : asOptionalText(body['event_type']),
    environment: isV1 ? null : asOptionalText(body['environment']),
    search: decodeSearch(body, null),
  });
}

/**
 * Reads the `status` of a typed error body, and the decoded object.
 *
 * @param body - The response body.
 * @returns The type, null when the body isn't an object with a string `status`, and the object.
 */
export function typedBody(body: Uint8Array): {
  readonly type: string | null;
  readonly object: JsonObject | null;
} {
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
