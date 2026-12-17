import { Environment } from '../enums.ts';
import { ConfigurationError } from '../errors/base.ts';
import type { ClientOptions, FetchLike } from '../options.ts';
import { LIVE_BASE_URL, MAX_RETRIES, MAX_RETRY_WAIT, SANDBOX_BASE_URL } from './defaults.ts';
import { isRecord } from './guards.ts';
import type { Logger } from './logging.ts';
import { makeError } from './make-error.ts';
import { userAgent } from './user-agent.ts';

const UNRECOGNISED_PREFIX = "The API key's prefix isn't recognised; pass baseUrl to use it.";
const CONTROL_PATTERN = /\p{Cc}/u;
const SPACE_OR_CONTROL_PATTERN = /[\s\p{Cc}]/u;
// `fetch` sends only these in a header: visible ASCII for a key, and ASCII with spaces for a User-Agent suffix.
const NON_ASCII_PATTERN = /[^\x20-\x7E]/u;
const CLIENT_OPTIONS = [
  'environment',
  'baseUrl',
  'requestTimeout',
  'maxRetries',
  'maxRetryWait',
  'httpClient',
  'fetch',
  'logger',
  'dangerouslyAllowBrowser',
  'userAgentSuffix',
] as const;

/** The validated, immutable configuration of a client. */
export interface ClientConfig {
  readonly apiKey: string;
  readonly environment: Environment | null;
  readonly baseUrl: string;
  readonly requestTimeout: number | null;
  readonly maxRetries: number;
  readonly maxRetryWait: number;
  readonly userAgent: string;
  readonly httpClient: FetchLike | null;
  readonly logger: Logger | null;
}

function configurationError(message: string): ConfigurationError {
  return makeError(ConfigurationError, message);
}

/** Whether the code is running in a browser, where an API key must never live. */
function isBrowser(): boolean {
  const globals: Readonly<Record<string, unknown>> = globalThis;
  const windowLike = globals['window'];
  return isRecord(windowLike) && 'document' in windowLike;
}

/** Refuses an option name the client doesn't recognise, so a typo isn't silently ignored. */
function rejectUnknownClientOptions(options: ClientOptions): void {
  const known: ReadonlySet<string> = new Set(CLIENT_OPTIONS);
  const unknown = Object.keys(options).filter((key) => !known.has(key));
  const [first] = unknown;
  if (first !== undefined) {
    const names = unknown.map((key) => `'${key}'`).join(', ');
    throw configurationError(`Unknown client option ${names}.`);
  }
}

/** Whether the standard URL parser's host is loopback: `localhost`, 127.0.0.0/8 or `[::1]`. */
function isLoopback(hostname: string): boolean {
  if (hostname.toLowerCase() === 'localhost' || hostname === '[::1]') {
    return true;
  }
  const parts = hostname.split('.');
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => /^[0-9]{1,3}$/u.test(part) && Number(part) <= 255)
  );
}

/**
 * Validates an origin plus version path with the standard URL parser (CONTRACT.md, "Requests").
 *
 * @param baseUrl - The base URL, including the API version.
 * @returns The base URL without its one trailing slash.
 * @throws {@link ConfigurationError} for an unusable URL; the message never holds the URL's userinfo.
 */
function validateBaseUrl(baseUrl: unknown): string {
  if (typeof baseUrl !== 'string') {
    throw configurationError('The base URL must be a string.');
  }
  if (baseUrl === '') {
    throw configurationError(
      `The base URL is empty. Include the API version, for example ${LIVE_BASE_URL}.`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch (error) {
    throw makeError(ConfigurationError, "The base URL isn't a valid URL.", {}, error);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw configurationError('The base URL must be an https URL, except to a loopback host.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw configurationError(
      'The base URL must not hold a user name or password; the API key goes in the apiKey argument.',
    );
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw configurationError('The base URL must not have a query or a fragment.');
  }
  const path = parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
  if (path === '') {
    throw configurationError(
      `The base URL ${parsed.href} has no path. Include the API version, for example ${LIVE_BASE_URL}.`,
    );
  }
  if (path.slice(1).split('/').at(-1) === 'v1') {
    throw configurationError(
      `The base URL ${parsed.href} points at API v1, which this SDK doesn't support. Use /v1.1 instead, for example ${LIVE_BASE_URL}.`,
    );
  }
  if (parsed.protocol === 'http:' && !isLoopback(parsed.hostname)) {
    throw configurationError('Plain http base URLs are allowed only to a loopback host.');
  }
  return `${parsed.origin}${path}`;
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

function validateMilliseconds(
  name: string,
  value: number | undefined,
  minimum: 'zero' | 'above zero',
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    (minimum === 'above zero' && value === 0)
  ) {
    throw configurationError(
      `${name} must be a finite number of milliseconds, ${minimum === 'zero' ? 'at least zero' : 'above zero'}.`,
    );
  }
  return value;
}

/** Throws a {@link ConfigurationError} for an empty key or one with whitespace or non-ASCII characters. */
function validateApiKey(apiKey: string): void {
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

function validateUserAgentSuffix(suffix: unknown): void {
  if (suffix === undefined) {
    return;
  }
  if (typeof suffix !== 'string') {
    throw configurationError('userAgentSuffix must be a string.');
  }
  if (CONTROL_PATTERN.test(suffix)) {
    throw configurationError('userAgentSuffix must be text without control characters.');
  }
  if (NON_ASCII_PATTERN.test(suffix)) {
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
    throw configurationError(UNRECOGNISED_PREFIX);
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
  rejectUnknownClientOptions(options);
  if (
    options.dangerouslyAllowBrowser !== undefined &&
    typeof options.dangerouslyAllowBrowser !== 'boolean'
  ) {
    throw configurationError('dangerouslyAllowBrowser must be a boolean.');
  }
  if (isBrowser() && options.dangerouslyAllowBrowser !== true) {
    throw configurationError(
      'This SDK is server-side only and does not run in a browser: an API key must never reach the browser. If you are testing in a jsdom or happy-dom environment, pass dangerouslyAllowBrowser: true to acknowledge that the key stays server-side.',
    );
  }
  validateApiKey(apiKey);
  const requestTimeout = validateMilliseconds(
    'requestTimeout',
    options.requestTimeout,
    'above zero',
  );
  const maxRetryWait =
    validateMilliseconds('maxRetryWait', options.maxRetryWait, 'zero') ?? MAX_RETRY_WAIT;
  const configuredMaxRetries = options.maxRetries;
  if (
    configuredMaxRetries !== undefined &&
    (!Number.isInteger(configuredMaxRetries) || configuredMaxRetries < 0)
  ) {
    throw configurationError('maxRetries must be a non-negative integer.');
  }
  const maxRetries = configuredMaxRetries ?? MAX_RETRIES;
  const suffix = options.userAgentSuffix;
  validateUserAgentSuffix(suffix);
  if (options.httpClient !== undefined && options.fetch !== undefined) {
    throw configurationError('Pass only one of httpClient or fetch.');
  }
  if (options.httpClient !== undefined && typeof options.httpClient !== 'function') {
    throw configurationError('httpClient must be a fetch function.');
  }
  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw configurationError('fetch must be a fetch function.');
  }
  if (options.logger !== undefined && typeof options.logger !== 'function') {
    throw configurationError('logger must be a function.');
  }
  const environment = resolveEnvironment(apiKey, options);
  let baseUrl: string;
  if (options.baseUrl === undefined) {
    if (environment === null) {
      throw configurationError(UNRECOGNISED_PREFIX);
    }
    baseUrl = environment === Environment.LIVE ? LIVE_BASE_URL : SANDBOX_BASE_URL;
  } else {
    baseUrl = validateBaseUrl(options.baseUrl);
  }
  return {
    apiKey,
    environment,
    baseUrl,
    requestTimeout: requestTimeout ?? null,
    maxRetries,
    maxRetryWait,
    userAgent: userAgent(suffix),
    httpClient: options.httpClient ?? options.fetch ?? null,
    logger: options.logger ?? null,
  };
}
