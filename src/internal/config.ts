import { Environment } from '../enums.ts';
import { ConfigurationError, InvalidArgumentError } from '../errors/base.ts';
import type { Coordinates } from '../models.ts';
import type { ClientOptions } from '../options.ts';
import { VERSION } from '../version.ts';
import { MAX_RETRIES, MAX_RETRY_WAIT } from './defaults.ts';
import { isRecord } from './guards.ts';
import { makeError } from './make-error.ts';

const LIVE_BASE_URL = 'https://alsoaskedapi.com/v1.1';
const SANDBOX_BASE_URL = 'https://sandbox.alsoaskedapi.com/v1.1';
const USER_AGENT_PRODUCT = 'also-asked-typescript';
const IDEMPOTENCY_KEY_PATTERN = /^[\u0021\u0023-\u002B\u002D-\u005B\u005D-\u007E]{1,255}$/u;
const SEARCH_ID_PATTERN = /^[A-Za-z0-9]+$/u;
const CONTROL_PATTERN = /\p{Cc}/u;
const SPACE_OR_CONTROL_PATTERN = /[\s\p{Cc}]/u;
// `fetch` sends only these in a header: visible ASCII for a key, and ASCII with spaces for a User-Agent suffix.
const NON_ASCII_PATTERN = /[^\x20-\x7E]/u;
const EXAMPLE_BASE_URL = 'https://alsoaskedapi.com/v1.1';

/** The validated, immutable configuration of a client. */
export interface ClientConfig {
  readonly apiKey: string;
  readonly environment: Environment | null;
  readonly baseUrl: string;
  readonly requestTimeout: number | null;
  readonly maxRetries: number;
  readonly maxRetryWait: number;
  readonly userAgent: string;
  readonly httpClient: typeof fetch | null;
}

function configurationError(message: string): ConfigurationError {
  return makeError(ConfigurationError, message);
}

/** Returns the argument error for a local check that failed. */
export function invalidArgument(argument: string, message: string): InvalidArgumentError {
  return makeError(InvalidArgumentError, message, { argument });
}

function member(source: unknown, ...path: readonly string[]): string | undefined {
  let current: unknown = source;
  for (const name of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[name];
  }
  return typeof current === 'string' ? current : undefined;
}

/** Returns the `(<runtime>/<version>)` part of the User-Agent. */
function runtimeToken(): string {
  const globals: Readonly<Record<string, unknown>> = globalThis;
  // A Worker with `nodejs_compat` also has `process.versions.node`, so the Workers marker comes first.
  if (member(globals['navigator'], 'userAgent') === 'Cloudflare-Workers') {
    return 'workers/unknown';
  }
  const bun = member(globals['process'], 'versions', 'bun');
  if (bun !== undefined) {
    return `bun/${bun}`;
  }
  const deno = member(globals['Deno'], 'version', 'deno');
  if (deno !== undefined) {
    return `deno/${deno}`;
  }
  const node = member(globals['process'], 'versions', 'node');
  if (node !== undefined) {
    return `node/${node}`;
  }
  return 'workers/unknown';
}

const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/u;
const LOOPBACK_V6 = /^0*:0*:0*:0*:0*:0*:0*:0*1$/u;
const URL_DELIMITER = /[/?#]/u;

function isLoopback(host: string): boolean {
  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  return bare === 'localhost' || bare === '::1' || LOOPBACK_V4.test(bare) || LOOPBACK_V6.test(bare);
}

function hasEmptyPath(candidate: string): boolean {
  const authority = candidate.slice(candidate.indexOf('//') + 2);
  const end = authority.search(URL_DELIMITER);
  return end === -1 || authority[end] !== '/';
}

/**
 * Validates and normalises an origin plus version path.
 *
 * @param baseUrl - The base URL, including the API version.
 * @returns The base URL without a trailing slash.
 * @throws {@link ConfigurationError} for an unusable URL.
 */
function validateBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed === '') {
    throw configurationError(
      `The base URL is empty. Include the API version, for example ${EXAMPLE_BASE_URL}.`,
    );
  }
  const candidate = trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch (error) {
    throw makeError(ConfigurationError, "The base URL isn't a valid URL.", {}, error);
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.hostname === '') {
    throw configurationError('The base URL must be an https URL, except to a loopback host.');
  }
  if (hasEmptyPath(candidate)) {
    throw configurationError(
      `The base URL ${candidate} has no path. Include the API version, for example ${EXAMPLE_BASE_URL}.`,
    );
  }
  if (parsed.protocol === 'http:' && !isLoopback(parsed.hostname)) {
    throw configurationError('Plain http base URLs are allowed only to a loopback host.');
  }
  return candidate;
}

function inferEnvironment(apiKey: string): Environment | null {
  if (apiKey.startsWith('aa-live-')) {
    return Environment.LIVE;
  }
  if (apiKey.startsWith('aa-sandbox-')) {
    return Environment.SANDBOX;
  }
  return null;
}

function nonNegativeNumber(name: string, value: number | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw configurationError(`${name} must be a finite number of milliseconds, at least zero.`);
  }
  return value;
}

/**
 * Checks a call's `waitTimeout`, when given.
 *
 * @param waitTimeout - The value in milliseconds.
 * @throws {@link InvalidArgumentError} unless it is a number that is zero or more, and not `NaN`.
 */
export function validateWaitTimeout(waitTimeout: number | undefined): void {
  if (
    waitTimeout !== undefined &&
    (typeof waitTimeout !== 'number' || Number.isNaN(waitTimeout) || waitTimeout < 0)
  ) {
    throw invalidArgument(
      'waitTimeout',
      'waitTimeout must be a number of milliseconds, zero or more.',
    );
  }
}

/**
 * Validates the constructor arguments and resolves the environment and base URL.
 *
 * @param apiKey - The API key.
 * @param options - The client options.
 * @returns The configuration.
 * @throws {@link ConfigurationError} for a bad key, option or environment.
 */
function checkApiKey(apiKey: string): void {
  if (typeof apiKey !== 'string' || apiKey === '') {
    throw configurationError('The API key is empty.');
  }
  if (SPACE_OR_CONTROL_PATTERN.test(apiKey)) {
    throw configurationError('The API key contains whitespace or control characters.');
  }
  if (NON_ASCII_PATTERN.test(apiKey)) {
    throw configurationError('The API key contains characters outside printable ASCII.');
  }
}

function checkUserAgentSuffix(suffix: string | undefined): void {
  if (suffix !== undefined && CONTROL_PATTERN.test(suffix)) {
    throw configurationError('userAgentSuffix must be text without control characters.');
  }
  if (suffix !== undefined && NON_ASCII_PATTERN.test(suffix)) {
    throw configurationError('userAgentSuffix must be printable ASCII.');
  }
}

/** Resolves the environment from the key's prefix and the `environment` option, which only asserts it. */
function resolveEnvironment(apiKey: string, options: ClientOptions): Environment | null {
  const inferred = inferEnvironment(apiKey);
  if (options.environment === undefined) {
    return inferred;
  }
  if (options.environment !== Environment.LIVE && options.environment !== Environment.SANDBOX) {
    throw configurationError("environment must be 'live' or 'sandbox'.");
  }
  if (inferred !== null && inferred !== options.environment) {
    throw configurationError(`The API key is for ${inferred}, not ${options.environment}.`);
  }
  if (inferred === null && options.baseUrl === undefined) {
    throw configurationError("The API key's prefix isn't recognised; pass baseUrl to use it.");
  }
  return options.environment;
}

/**
 * Validates the constructor arguments and resolves the environment and base URL.
 *
 * @param apiKey - The API key.
 * @param options - The client options.
 * @returns The configuration.
 * @throws {@link ConfigurationError} for a bad key, option or environment.
 */
export function makeConfig(apiKey: string, options: ClientOptions): ClientConfig {
  checkApiKey(apiKey);
  const requestTimeout = nonNegativeNumber('requestTimeout', options.requestTimeout);
  const maxRetryWait = nonNegativeNumber('maxRetryWait', options.maxRetryWait) ?? MAX_RETRY_WAIT;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw configurationError('maxRetries must be a non-negative integer.');
  }
  const suffix = options.userAgentSuffix;
  checkUserAgentSuffix(suffix);
  if (options.httpClient !== undefined && typeof options.httpClient !== 'function') {
    throw configurationError('httpClient must be a fetch function.');
  }
  const environment = resolveEnvironment(apiKey, options);
  let baseUrl: string;
  if (options.baseUrl === undefined) {
    if (environment === null) {
      throw configurationError("The API key's prefix isn't recognised; pass baseUrl to use it.");
    }
    baseUrl = environment === Environment.LIVE ? LIVE_BASE_URL : SANDBOX_BASE_URL;
  } else {
    baseUrl = validateBaseUrl(options.baseUrl);
  }
  const agent = `${USER_AGENT_PRODUCT}/${VERSION} (${runtimeToken()})`;
  return {
    apiKey,
    environment,
    baseUrl,
    requestTimeout,
    maxRetries,
    maxRetryWait,
    userAgent: suffix === undefined || suffix === '' ? agent : `${agent} ${suffix}`,
    httpClient: options.httpClient ?? null,
  };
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
  const list: readonly unknown[] = values;
  const strings = list.filter((term): term is string => typeof term === 'string');
  if (strings.length === 0 || strings.length !== list.length) {
    throw invalidArgument('terms', 'terms must be a non-empty array of strings.');
  }
  return strings;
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
 * @throws {@link InvalidArgumentError} when it isn't an integer.
 */
export function validateInteger(name: string, value: number | undefined): void {
  if (value !== undefined && !Number.isInteger(value)) {
    throw invalidArgument(name, `${name} must be an integer.`);
  }
}
