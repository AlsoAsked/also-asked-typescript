import type { RateLimit, ResponseMeta } from '../models.ts';
import { type TypedBody, typedBody } from './decode.ts';

const DIGITS = /^[0-9]+$/u;
const IMF_FIXDATE =
  /^(?<weekday>Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?<day>[0-9]{2}) (?<month>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?<year>[0-9]{4}) (?<hour>[0-9]{2}):(?<minute>[0-9]{2}):(?<second>[0-9]{2}) GMT$/u;
const LEADING_ZEROS = /^0+/u;
const WEEKDAYS: readonly string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS: readonly string[] = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MILLISECONDS_PER_SECOND = 1000;
/** The longest `Retry-After` delay the SDK uses or reports: 365 days, in seconds (CONTRACT.md, "Rate limits"). */
const MAX_RETRY_AFTER_SECONDS = 31_536_000;

/** The `Content-Encoding` names `fetch` decodes before the SDK reads the body. */
const DECODED_ENCODINGS: ReadonlySet<string> = new Set([
  'identity',
  'gzip',
  'x-gzip',
  'deflate',
  'br',
  'zstd',
]);

/** Whether `fetch` decodes every coding in a `Content-Encoding` header value. */
export function isDecodedEncoding(value: string): boolean {
  const tokens = value.split(',').map((token) => token.trim().toLowerCase());
  return tokens.every((token) => DECODED_ENCODINGS.has(token));
}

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
   * The `Content-Encoding` of a non-empty 2xx body the stack left undecoded, or null: `fetch` decodes only the
   * names in {@link DECODED_ENCODINGS}, so any other token means the body is still encoded. Empty bodies stay
   * empty regardless of encoding.
   */
  get undecodedEncoding(): string | null {
    const value = this.header('Content-Encoding');
    if (this.status < 200 || this.status >= 300 || value === null || this.body.length === 0) {
      return null;
    }
    return isDecodedEncoding(value) ? null : value.trim();
  }

  /**
   * Returns an identifier header (`X-Request-Id`, `CF-Ray`), or null when it is missing or empty, or holds a comma:
   * `fetch` joins a repeated header with a comma and a space, and a header that occurs more than once counts as
   * missing.
   */
  identifier(name: string): string | null {
    return usableIdentifier(this.header(name));
  }

  /**
   * Returns the Ray ID an error reports: the usable `CF-Ray` header, or for an error response the Cloudflare JSON
   * body's `ray_id` when it is a non-empty string without a comma. A 2xx body's `ray_id` is not a Ray ID.
   */
  observedRayId(): string | null {
    const header = this.identifier('CF-Ray');
    if (header !== null || this.status < 300) {
      return header;
    }
    const value = this.typed.object?.['ray_id'];
    return typeof value === 'string' ? usableIdentifier(value) : null;
  }

  /**
   * Returns a header's value, matched case-insensitively. `fetch` gives a repeated header as one value joined with
   * a comma and a space, which the grammar of every header the SDK reads refuses.
   */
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

/** Returns an identifier value when it is non-empty and holds no comma. */
function usableIdentifier(value: string | null): string | null {
  return value === null || value === '' || value.includes(',') ? null : value;
}

/**
 * Parses an IMF-fixdate strictly: the exact form, a date and time that exist, and the weekday of that date.
 *
 * @param value - The header's value.
 * @returns Milliseconds since the epoch, or null for anything else (an obsolete form, 31 Feb, a wrong weekday).
 */
function parseImfFixdate(value: string): number | null {
  const parts = IMF_FIXDATE.exec(value)?.groups;
  if (parts === undefined) {
    return null;
  }
  const weekday = parts['weekday'];
  const [dayNumber = 0, yearNumber = 0, hours = 0, minutes = 0, seconds = 0] = [
    parts['day'],
    parts['year'],
    parts['hour'],
    parts['minute'],
    parts['second'],
  ].map(Number);
  const monthIndex = MONTHS.indexOf(parts['month'] ?? '');
  if (yearNumber < 1 || hours > 23 || minutes > 59 || seconds > 59) {
    return null;
  }
  const date = new Date(0);
  date.setUTCFullYear(yearNumber, monthIndex, dayNumber);
  date.setUTCHours(hours, minutes, seconds, 0);
  if (
    date.getUTCFullYear() !== yearNumber ||
    date.getUTCMonth() !== monthIndex ||
    date.getUTCDate() !== dayNumber ||
    WEEKDAYS[date.getUTCDay()] !== weekday
  ) {
    return null;
  }
  return date.getTime();
}

/** Clamps a delay to 0 … 365 days, in milliseconds. */
function clampDelay(milliseconds: number): number {
  return Math.min(MAX_RETRY_AFTER_SECONDS * MILLISECONDS_PER_SECOND, Math.max(0, milliseconds));
}

/**
 * Parses `Retry-After` as delta-seconds or an IMF-fixdate measured against the response's `Date`, and clamps it to
 * 0 … 365 days (CONTRACT.md, "Rate limits").
 *
 * @param reply - The response.
 * @param now - The local wall clock, in milliseconds, used when the response has no valid IMF-fixdate `Date`.
 * @returns The wait in milliseconds, or null when the header is missing or unusable.
 */
export function parseRetryAfter(reply: Reply, now: number): number | null {
  const value = reply.header('Retry-After');
  if (value === null) {
    return null;
  }
  if (DIGITS.test(value)) {
    // Read as text, so a value of any length neither overflows nor loses its digits.
    const digits = value.replace(LEADING_ZEROS, '');
    return digits.length > String(MAX_RETRY_AFTER_SECONDS).length
      ? clampDelay(Number.POSITIVE_INFINITY)
      : clampDelay(Number(digits) * MILLISECONDS_PER_SECOND);
  }
  const retryAt = parseImfFixdate(value);
  if (retryAt === null) {
    return null;
  }
  // A `Date` that isn't a valid IMF-fixdate counts as absent: the local clock measures the wait.
  const dateHeader = reply.header('Date');
  const date = dateHeader === null ? null : parseImfFixdate(dateHeader);
  return clampDelay(retryAt - (date ?? now));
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
  const requestId = reply.identifier('X-Request-Id');
  const rayId = reply.identifier('CF-Ray');
  const credits = integerHeader(reply, 'X-AlsoAsked-Credits', MAX_COUNT);
  const limit = integerHeader(reply, 'X-RateLimit-Limit', MAX_COUNT);
  const remaining = integerHeader(reply, 'X-RateLimit-Remaining', MAX_COUNT);
  const reset = integerHeader(reply, 'X-RateLimit-Reset', MAX_RESET);
  let rateLimit: RateLimit | null = null;
  if (limit !== null && remaining !== null && reset !== null) {
    rateLimit = { limit, remaining, resetAt: new Date(reset * 1000) };
  }
  return {
    ...(requestId === null ? {} : { requestId }),
    ...(rayId === null ? {} : { rayId }),
    ...(credits === null ? {} : { credits }),
    ...(rateLimit === null ? {} : { rateLimit }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    replayed,
  };
}
