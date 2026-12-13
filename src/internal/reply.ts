import type { RateLimit, ResponseMeta } from '../models.ts';
import { type TypedBody, typedBody } from './decode.ts';

const DIGITS = /^[0-9]+$/u;
const HTTP_DATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/u;

/** The `Content-Encoding` names `fetch` decodes before the SDK reads the body. */
const DECODED_ENCODINGS: ReadonlySet<string> = new Set([
  'identity',
  'gzip',
  'x-gzip',
  'deflate',
  'br',
  'zstd',
]);

/** One HTTP response, with its body read. */
export class Reply {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
  readonly arrivedAt: number;
  #typed: TypedBody | undefined;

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

  /** The body as an error body: its string `status` and its object, parsed once. */
  get typed(): TypedBody {
    this.#typed ??= typedBody(this.body);
    return this.#typed;
  }

  /** Whether the status is a 3xx, which the SDK never follows. */
  get isRedirect(): boolean {
    return this.status >= 300 && this.status < 400;
  }

  /**
   * The `Content-Encoding` of a 2xx the stack left undecoded, or null: `fetch` decodes only the names in
   * {@link DECODED_ENCODINGS}, so any other token means the body is still encoded.
   */
  get undecodedEncoding(): string | null {
    const value = this.header('Content-Encoding');
    if (this.status < 200 || this.status >= 300 || value === null) {
      return null;
    }
    const tokens = value.split(',').map((token) => token.trim().toLowerCase());
    return tokens.every((token) => DECODED_ENCODINGS.has(token)) ? null : value.trim();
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

/** Reads a header that must be digits and no larger than `max`; anything else counts as missing. */
function integerHeader(reply: Reply, name: string, max: number): number | null {
  const value = reply.header(name);
  if (value === null || !DIGITS.test(value)) {
    return null;
  }
  const number = Number(value);
  return number <= max ? number : null;
}

/** 2^53 - 1, the largest integer every language holds exactly. */
const MAX_COUNT = Number.MAX_SAFE_INTEGER;

/** 9999-12-31T23:59:59Z in seconds, the last date every language formats. */
const MAX_RESET = 253_402_300_799;

/**
 * Builds the response metadata from the headers; unlike the body's fields, a missing header is left out of the
 * metadata, never zero-filled.
 *
 * @param reply - The response.
 * @param idempotencyKey - The key the call sent, on searches.
 * @param replayed - Whether the server replayed an earlier search for the key.
 * @returns The metadata.
 */
export function responseMeta(
  reply: Reply,
  idempotencyKey?: string,
  replayed = false,
): ResponseMeta {
  const requestId = reply.header('X-Request-Id');
  const rayId = reply.header('CF-Ray');
  const credits = integerHeader(reply, 'X-AlsoAsked-Credits', MAX_COUNT);
  const limit = integerHeader(reply, 'X-RateLimit-Limit', MAX_COUNT);
  const remaining = integerHeader(reply, 'X-RateLimit-Remaining', MAX_COUNT);
  const reset = integerHeader(reply, 'X-RateLimit-Reset', MAX_RESET);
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
