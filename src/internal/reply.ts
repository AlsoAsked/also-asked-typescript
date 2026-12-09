import type { RateLimit, ResponseMeta } from '../models.ts';

const DIGITS = /^[0-9]+$/u;
const HTTP_DATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/u;

/** One HTTP response, with its body read and the IDs of the attempts that led to it. */
export class Reply {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  body: Uint8Array;
  arrivedAt: number;
  requestIds: readonly string[] = [];
  rayIds: readonly string[] = [];
  attempts = 0;

  constructor(
    status: number,
    headers: readonly (readonly [string, string])[],
    body: Uint8Array,
    arrivedAt: number,
  ) {
    this.status = status;
    this.headers = headers;
    this.body = body;
    this.arrivedAt = arrivedAt;
  }

  /** Returns the first value of a header, matched case-insensitively. */
  header(name: string): string | null {
    const lower = name.toLowerCase();
    for (const [key, value] of this.headers) {
      if (key.toLowerCase() === lower) {
        return value;
      }
    }
    return null;
  }
}

function parseHttpDate(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Parses `Retry-After` as seconds or an HTTP date relative to the response's `Date`.
 *
 * @param reply - The response.
 * @param now - The local wall clock, in milliseconds, used only when the response has no `Date`.
 * @returns The wait in milliseconds, or null when the header is missing or unusable.
 */
export function parseRetryAfter(reply: Reply, now: number): number | null {
  const value = reply.header('Retry-After');
  if (value === null) {
    return null;
  }
  if (DIGITS.test(value)) {
    return Number(value) * 1000;
  }
  const dateHeader = reply.header('Date');
  const date = dateHeader === null ? null : parseHttpDate(dateHeader);
  if (dateHeader !== null && date === null) {
    return null;
  }
  if (!HTTP_DATE.test(value)) {
    return null;
  }
  const retryAt = parseHttpDate(value);
  if (retryAt === null) {
    return null;
  }
  return Math.max(0, retryAt - (date ?? now));
}

function integerHeader(reply: Reply, name: string, pattern: RegExp): number | null {
  const value = reply.header(name);
  return value !== null && pattern.test(value) ? Number(value) : null;
}

const INTEGER_HEADER = /^-?[0-9]+$/u;

/**
 * Builds the response metadata from the headers, never zero-filling a missing value.
 *
 * @param reply - The response.
 * @param idempotencyKey - The key the call sent, on searches.
 * @param replayed - Whether the server replayed an earlier search for the key.
 * @returns The metadata.
 */
export function responseMeta(
  reply: Reply | null,
  idempotencyKey?: string,
  replayed = false,
): ResponseMeta {
  const requestId = reply?.header('X-Request-Id') ?? null;
  const rayId = reply?.header('CF-Ray') ?? null;
  const credits =
    reply === null ? null : integerHeader(reply, 'X-AlsoAsked-Credits', INTEGER_HEADER);
  const limit = reply === null ? null : integerHeader(reply, 'X-RateLimit-Limit', DIGITS);
  const remaining = reply === null ? null : integerHeader(reply, 'X-RateLimit-Remaining', DIGITS);
  const reset = reply === null ? null : integerHeader(reply, 'X-RateLimit-Reset', DIGITS);
  let rateLimit: RateLimit | null = null;
  if (limit !== null && remaining !== null && reset !== null) {
    rateLimit = { limit, remaining, resetAt: new Date(reset * 1000) };
  }
  return {
    ...(requestId === null || requestId === '' ? {} : { requestId }),
    ...(rayId === null || rayId === '' ? {} : { rayId }),
    ...(credits === null ? {} : { credits }),
    ...(rateLimit === null ? {} : { rateLimit }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    replayed,
  };
}
