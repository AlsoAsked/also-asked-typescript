/** Turns what a call returned into the contract's normalised form, and compares it with an expectation. */
import type { Json } from './corpus.ts';

function rfc3339(value: Date): string {
  const iso = value.toISOString();
  const [head, fraction] = iso.slice(0, -1).split('.');
  const digits = (fraction ?? '').replace(/0+$/u, '');
  return `${head}${digits === '' ? '' : `.${digits}`}Z`;
}

function descendantPositions(value: Json): number[][] {
  return [...(value.resultsDepthFirst() as Iterable<Json>)].map((item) => [
    ...(item.position as number[]),
  ]);
}

function coordinates(value: Json): Json {
  return value === null ? null : { latitude: value.latitude, longitude: value.longitude };
}

export function normaliseMeta(value: Json): Json {
  return {
    requestId: value.requestId ?? null,
    rayId: value.rayId ?? null,
    credits: value.credits ?? null,
    rateLimit:
      value.rateLimit === undefined
        ? null
        : {
            limit: value.rateLimit.limit,
            remaining: value.rateLimit.remaining,
            resetAt: rfc3339(value.rateLimit.resetAt),
          },
    idempotencyKey: value.idempotencyKey ?? null,
    replayed: value.replayed,
  };
}

function searchBase(value: Json): Json {
  return {
    id: value.id,
    language: value.language,
    region: value.region,
    coordinates: coordinates(value.coordinates),
    status: value.status,
    deleted: value.deleted,
    depth: value.depth,
    cached: value.cached,
    createdAt: rfc3339(value.createdAt),
    updatedAt: rfc3339(value.updatedAt),
    cachedAt: value.cachedAt === null ? null : rfc3339(value.cachedAt),
  };
}

function result(value: Json): Json {
  return {
    question: value.question,
    position: [...value.position],
    answerExcerpt: value.answerExcerpt,
    answerHref: value.answerHref,
    answerPageTitle: value.answerPageTitle,
    aiOverview: value.aiOverview,
    aiOverviewHrefs: [...value.aiOverviewHrefs],
    aiOverviewPageTitles: [...value.aiOverviewPageTitles],
    results: (value.results as Json[]).map(result),
    resultsDepthFirst: descendantPositions(value),
  };
}

function query(value: Json): Json {
  return {
    term: value.term,
    status: value.status,
    languageFallback: value.languageFallback,
    regionFallback: value.regionFallback,
    results: (value.results as Json[]).map(result),
    isSuccess: value.isSuccess,
    resultsDepthFirst: descendantPositions(value),
  };
}

function modelKind(value: Json): string {
  const name = (value.constructor as { name?: string }).name ?? '';
  const kinds: Record<string, string> = {
    SearchModel: 'search',
    SearchSummaryModel: 'summary',
    SearchPageModel: 'page',
    AccountModel: 'account',
    WebhookEventModel: 'event',
  };
  return kinds[name] ?? 'plain';
}

/** Dumps an SDK value into the contract's normalised shape. */
export function normaliseValue(value: Json, kind?: string): Json {
  if (value === null || value === undefined) {
    return value ?? null;
  }
  if (Array.isArray(value)) {
    return value.map((item: Json) => normaliseValue(item));
  }
  if (value instanceof Date) {
    return rfc3339(value);
  }
  if (typeof value !== 'object') {
    return value;
  }
  switch (kind ?? modelKind(value)) {
    case 'search':
      return {
        ...searchBase(value),
        queries: (value.queries as Json[]).map(query),
        isComplete: value.isComplete,
        isDeleted: value.isDeleted,
        resultsDepthFirst: descendantPositions(value),
      };
    case 'summary':
      return { ...searchBase(value), terms: [...value.terms], isDeleted: value.isDeleted };
    case 'page':
      return {
        results: (value.results as Json[]).map((item) => normaliseValue(item, 'summary')),
        total: value.total,
        page: value.page,
      };
    case 'account':
      return {
        id: value.id,
        name: value.name,
        email: value.email,
        planType: value.planType,
        credits: value.credits,
        planCredits: value.planCredits,
        payAsYouGoCredits: value.payAsYouGoCredits,
        creditsResetAt: rfc3339(value.creditsResetAt),
        registeredAt: rfc3339(value.registeredAt),
      };
    case 'event':
      return {
        eventId: value.eventId,
        format: value.format,
        type: value.type,
        environment: value.environment,
        search: normaliseValue(value.search, 'search'),
      };
    default:
      return Object.fromEntries(
        Object.entries(value as Record<string, Json>).map(([key, item]) => [
          key,
          normaliseValue(item),
        ]),
      );
  }
}

/** The flat dump CONTRACT.md fixes for `searchInputs`: the terms, then each option or null when it wasn't sent. */
function searchInputs(value: Json): Json {
  const options: Json = value.options ?? {};
  return {
    terms: [...value.terms],
    language: options.language ?? null,
    region: options.region ?? null,
    depth: options.depth ?? null,
    fresh: options.fresh ?? null,
    notifyWebhooks: options.notifyWebhooks ?? null,
    coordinates: coordinates(options.coordinates ?? null),
  };
}

const CLASS_NAMES: Record<string, string> = {
  APIError: 'ApiError',
  APIConnectionError: 'ApiConnectionError',
  APITimeoutError: 'ApiTimeoutError',
};

export function errorClass(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return CLASS_NAMES[name] ?? name;
}

/** Dumps an error's fields in the normalised shape. */
export function normaliseError(error: unknown): Json {
  if (!(error instanceof Error)) {
    return { class: typeof error, message: String(error) };
  }
  const fields = error as unknown as Record<string, Json>;
  const out: Json = {
    class: errorClass(error),
    message: error.message,
    retryable: fields['retryable'],
    requestId: fields['requestId'] ?? null,
    rayId: fields['rayId'] ?? null,
    credits: fields['credits'] ?? null,
    rateLimit:
      fields['rateLimit'] === undefined
        ? null
        : {
            limit: fields['rateLimit'].limit,
            remaining: fields['rateLimit'].remaining,
            resetAt: rfc3339(fields['rateLimit'].resetAt),
          },
    retryAfter: fields['retryAfter'] === undefined ? null : Number(fields['retryAfter']) / 1000,
    searchId: fields['searchId'] ?? null,
  };
  for (const name of [
    'type',
    'statusCode',
    'requestIds',
    'rayIds',
    'attempts',
    'idempotencyKey',
    'contentType',
    'bodyExcerpt',
    'fieldErrors',
    'page',
    'searchInputs',
    'firstSentAt',
    'retryBefore',
    'lastSearch',
    'reason',
    'allow',
    'location',
    'argument',
    'maxBodyBytes',
  ]) {
    if (!(name in fields)) {
      continue;
    }
    let value: Json = fields[name];
    if (name === 'firstSentAt' || name === 'retryBefore') {
      value = rfc3339(value as Date);
    } else if (name === 'lastSearch') {
      value = normaliseValue(value, 'search');
    } else if (name === 'requestIds' || name === 'rayIds') {
      value = [...(value as string[])];
    } else if (name === 'searchInputs') {
      value = searchInputs(value);
    }
    out[name] = value;
  }
  if (out.class === 'IdempotencyKeyMismatchError') {
    out.fieldErrors ??= [];
  }
  return out;
}

export function match(actual: Json, expected: Json): boolean {
  if (expected === '$any') {
    return true;
  }
  if (expected === '$absent') {
    return actual === null || actual === undefined;
  }
  if (expected === '$uuid4') {
    return (
      typeof actual === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(actual)
    );
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item: Json, index: number) => match(actual[index], item))
    );
  }
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
      return false;
    }
    return Object.entries(expected as Record<string, Json>).every(([key, value]) =>
      match((actual as Record<string, Json>)[key], value),
    );
  }
  return actual === expected;
}

/** Lists what an actual value lacks of an expected one. */
export function missing(actual: Json, expected: Json, path = 'value'): string[] {
  if (match(actual, expected)) {
    return [];
  }
  const out: string[] = [];
  if (
    typeof expected === 'object' &&
    expected !== null &&
    !Array.isArray(expected) &&
    typeof actual === 'object' &&
    actual !== null &&
    !Array.isArray(actual)
  ) {
    for (const [key, value] of Object.entries(expected as Record<string, Json>)) {
      const item = (actual as Record<string, Json>)[key];
      if (key in (actual as object) || match(item, value)) {
        out.push(...missing(item, value, `${path}.${key}`));
      } else {
        out.push(`${path}.${key} missing`);
      }
    }
  } else if (Array.isArray(expected) && Array.isArray(actual)) {
    if (actual.length !== expected.length) {
      out.push(`${path} length ${actual.length} != ${expected.length}`);
    }
    expected.forEach((item: Json, index: number) => {
      out.push(...missing(actual[index], item, `${path}[${index}]`));
    });
  } else {
    out.push(`${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  }
  return out;
}
