import { Environment } from '../enums.ts';
import { ConfigurationError } from '../errors/base.ts';
import type { ClientOptions } from '../options.ts';
import { LIVE_BASE_URL, MAX_RETRIES, MAX_RETRY_WAIT, SANDBOX_BASE_URL } from './defaults.ts';
import { makeError } from './make-error.ts';
import { userAgent } from './user-agent.ts';

const UNRECOGNISED_PREFIX = "The API key's prefix isn't recognised; pass baseUrl to use it.";
const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/u;
const URL_DELIMITER = /[/?#]/u;
const CONTROL_PATTERN = /\p{Cc}/u;
const SPACE_OR_CONTROL_PATTERN = /[\s\p{Cc}]/u;
// `fetch` sends only these in a header: visible ASCII for a key, and ASCII with spaces for a User-Agent suffix.
const NON_ASCII_PATTERN = /[^\x20-\x7E]/u;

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

function isLoopback(host: string): boolean {
  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  return bare === 'localhost' || bare === '::1' || LOOPBACK_V4.test(bare);
}

/**
 * Whether the URL has no path. It reads the raw text, because the parsed `URL` gives `https://host` the path `/`
 * and so can't tell it from `https://host/`.
 */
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
      `The base URL is empty. Include the API version, for example ${LIVE_BASE_URL}.`,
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
  if (parsed.username !== '' || parsed.password !== '') {
    throw configurationError(
      'The base URL must not hold a user name or password; the API key goes in the apiKey argument.',
    );
  }
  if (candidate.includes('?') || candidate.includes('#')) {
    throw configurationError('The base URL must not have a query or a fragment.');
  }
  if (hasEmptyPath(candidate)) {
    throw configurationError(
      `The base URL ${candidate} has no path. Include the API version, for example ${LIVE_BASE_URL}.`,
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

function validateUserAgentSuffix(suffix: string | undefined): void {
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
  validateApiKey(apiKey);
  const requestTimeout = validateMilliseconds(
    'requestTimeout',
    options.requestTimeout,
    'above zero',
  );
  const maxRetryWait =
    validateMilliseconds('maxRetryWait', options.maxRetryWait, 'zero') ?? MAX_RETRY_WAIT;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw configurationError('maxRetries must be a non-negative integer.');
  }
  const suffix = options.userAgentSuffix;
  validateUserAgentSuffix(suffix);
  if (options.httpClient !== undefined && typeof options.httpClient !== 'function') {
    throw configurationError('httpClient must be a fetch function.');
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
    httpClient: options.httpClient ?? null,
  };
}
