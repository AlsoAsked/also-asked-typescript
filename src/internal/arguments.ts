import { InvalidArgumentError } from '../errors/base.ts';
import type { Coordinates } from '../models.ts';
import { makeError } from './make-error.ts';

const IDEMPOTENCY_KEY_PATTERN = /^[\u0021\u0023-\u002B\u002D-\u005B\u005D-\u007E]{1,255}$/u;
const SEARCH_ID_PATTERN = /^[A-Za-z0-9]+$/u;

/**
 * Refuses an option object with a property the SDK doesn't know, so a typo isn't silently ignored.
 *
 * @param options - The options object, or nothing.
 * @param allowed - The option names the call accepts.
 * @throws {@link InvalidArgumentError} naming the first unknown option.
 */
export function rejectUnknownOptions(
  options: object | undefined | null,
  allowed: readonly string[],
): void {
  if (typeof options !== 'object' || options === null) {
    return;
  }
  const known = new Set(allowed);
  const unknown = Object.keys(options).filter((key) => !known.has(key));
  const [first] = unknown;
  if (first !== undefined) {
    const names = unknown.map((key) => `'${key}'`).join(', ');
    throw invalidArgument(first, `Unknown option ${names}.`);
  }
}

/** The per-call limit overrides every method accepts, in milliseconds. */
export interface CallLimits {
  readonly requestTimeout?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly maxRetryWait?: number | undefined;
}

/**
 * Validates the per-call limit overrides, naming the first invalid argument.
 *
 * @param options - The call's options.
 * @returns The overrides, absent values left undefined.
 * @throws {@link InvalidArgumentError} for a zero or negative `requestTimeout`, or a negative, non-finite or
 * non-integer `maxRetries` or `maxRetryWait`.
 */
export function validateCallLimits(options: CallLimits): CallLimits {
  const { requestTimeout, maxRetries, maxRetryWait } = options;
  if (
    requestTimeout !== undefined &&
    (typeof requestTimeout !== 'number' || !Number.isFinite(requestTimeout) || requestTimeout <= 0)
  ) {
    throw invalidArgument(
      'requestTimeout',
      'requestTimeout must be a finite number of milliseconds above zero.',
    );
  }
  if (
    maxRetries !== undefined &&
    (typeof maxRetries !== 'number' || !Number.isInteger(maxRetries) || maxRetries < 0)
  ) {
    throw invalidArgument('maxRetries', 'maxRetries must be a non-negative integer.');
  }
  if (
    maxRetryWait !== undefined &&
    (typeof maxRetryWait !== 'number' || !Number.isFinite(maxRetryWait) || maxRetryWait < 0)
  ) {
    throw invalidArgument(
      'maxRetryWait',
      'maxRetryWait must be a finite number of milliseconds at least zero.',
    );
  }
  return { requestTimeout, maxRetries, maxRetryWait };
}

/**
 * Returns the argument error for a local check that failed.
 *
 * @param argument - The argument's name.
 * @param message - What is wrong with it.
 * @param cause - The error that showed it, when there is one.
 * @returns The error to throw.
 */
export function invalidArgument(
  argument: string,
  message: string,
  cause?: unknown,
): InvalidArgumentError {
  return makeError(InvalidArgumentError, message, { argument }, cause);
}

const OPTIONAL_INPUTS = [
  'language',
  'region',
  'depth',
  'fresh',
  'notifyWebhooks',
  'coordinates',
  'idempotencyKey',
  'waitTimeout',
] as const;

/**
 * Refuses a `null` where an input may only be left out, as JavaScript callers can pass one.
 *
 * @param options - The search options and call options.
 * @throws {@link InvalidArgumentError} naming the first input that is `null`.
 */
export function rejectNullInputs(options: object): void {
  for (const name of OPTIONAL_INPUTS) {
    if (Reflect.get(options, name) === null) {
      throw invalidArgument(name, `${name} must be left out or have a value, not null.`);
    }
  }
}

/**
 * Checks a call's `signal`, which a JavaScript caller may have set to `null` or to something that isn't one.
 *
 * @param signal - The call's `signal`.
 * @throws {@link InvalidArgumentError} when it is set but isn't an `AbortSignal`. It is checked by its shape, so a
 * signal from another realm passes.
 */
export function validateSignal(signal: unknown): void {
  if (signal === undefined) {
    return;
  }
  const looksLikeSignal =
    typeof signal === 'object' &&
    signal !== null &&
    'aborted' in signal &&
    'addEventListener' in signal &&
    typeof signal.addEventListener === 'function' &&
    'throwIfAborted' in signal &&
    typeof signal.throwIfAborted === 'function';
  if (!looksLikeSignal) {
    throw invalidArgument('signal', 'signal must be left out or be an AbortSignal.');
  }
}

/**
 * Checks a call's `waitTimeout`, when given.
 *
 * @param waitTimeout - The value in milliseconds.
 * @returns The value.
 * @throws {@link InvalidArgumentError} unless it is a finite number that is zero or more.
 */
export function validateWaitTimeout(waitTimeout: number | undefined): number | undefined {
  if (
    waitTimeout !== undefined &&
    (typeof waitTimeout !== 'number' || !Number.isFinite(waitTimeout) || waitTimeout < 0)
  ) {
    throw invalidArgument(
      'waitTimeout',
      'waitTimeout must be a finite number of milliseconds, zero or more.',
    );
  }
  return waitTimeout;
}

/**
 * Checks a search ID before it reaches the URL path.
 *
 * @param searchId - The search ID.
 * @returns The ID.
 * @throws {@link InvalidArgumentError} when it isn't a non-empty run of ASCII letters and digits.
 */
export function validateSearchId(searchId: string): string {
  if (typeof searchId !== 'string' || !SEARCH_ID_PATTERN.test(searchId)) {
    throw invalidArgument(
      'searchId',
      'searchId must be a non-empty run of ASCII letters and digits.',
    );
  }
  return searchId;
}

/**
 * Checks an idempotency key's format, without trimming or rewriting it.
 *
 * @param key - The key.
 * @returns The key.
 * @throws {@link InvalidArgumentError} when the format is wrong.
 */
export function validateIdempotencyKey(key: string): string {
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw invalidArgument(
      'idempotencyKey',
      'idempotencyKey must be 1 to 255 visible ASCII characters, with no space, double quote, comma, backslash, CR or LF.',
    );
  }
  return key;
}

/**
 * Returns the terms as an array, rejecting values that would build a malformed request.
 *
 * @param terms - One term or an ordered list of terms.
 * @returns The terms.
 * @throws {@link InvalidArgumentError} for an empty list or a value that isn't text.
 */
export function validateTerms(terms: string | readonly string[]): readonly string[] {
  const values: unknown = typeof terms === 'string' ? [terms] : terms;
  if (!Array.isArray(values)) {
    throw invalidArgument('terms', 'terms must be a string or an ordered array of strings.');
  }
  // Array.from fills the holes of a sparse array, which `every` would skip; the copy is what is sent.
  const list: readonly unknown[] = Array.from(values as readonly unknown[]);
  if (list.length === 0 || !list.every((term): term is string => typeof term === 'string')) {
    throw invalidArgument('terms', 'terms must be a non-empty array of strings.');
  }
  return list;
}

/**
 * Rejects non-finite coordinates locally; the server checks the ranges.
 *
 * @param coordinates - The point that localises the search, if any.
 * @returns The coordinates.
 * @throws {@link InvalidArgumentError} for NaN or an infinity.
 */
export function validateCoordinates(coordinates: Coordinates | undefined): Coordinates | undefined {
  if (coordinates === undefined) {
    return undefined;
  }
  if (
    typeof coordinates.latitude !== 'number' ||
    typeof coordinates.longitude !== 'number' ||
    !Number.isFinite(coordinates.latitude) ||
    !Number.isFinite(coordinates.longitude)
  ) {
    throw invalidArgument('coordinates', 'coordinates must hold two finite numbers.');
  }
  return Object.freeze({ latitude: coordinates.latitude, longitude: coordinates.longitude });
}

/**
 * Checks that a numeric option, when given, is an integer.
 *
 * @param name - The option's name.
 * @param value - The value.
 * @returns The value.
 * @throws {@link InvalidArgumentError} when it isn't an integer.
 */
export function validateInteger(name: string, value: number | undefined): number | undefined {
  if (value !== undefined && !Number.isInteger(value)) {
    throw invalidArgument(name, `${name} must be an integer.`);
  }
  return value;
}
