import { Environment } from '../enums.ts';
import { ConfigurationError } from '../errors/base.ts';
import type { ClientOptions } from '../options.ts';
import { LIVE_BASE_URL, MAX_RETRIES, MAX_RETRY_WAIT, SANDBOX_BASE_URL } from './defaults.ts';
import { isRecord } from './guards.ts';
import { makeError } from './make-error.ts';
import { userAgent } from './user-agent.ts';

const UNRECOGNISED_PREFIX = "The API key's prefix isn't recognised; pass baseUrl to use it.";
const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/u;
const URL_DELIMITER = /[/?#]/u;
const PORT_SUFFIX = /:(?<port>[0-9]*)$/u;
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/iu;
const NON_ASCII_HOST = /[^\x21-\x7E]/u;
const EDGE_WHITESPACE = /^\s|\s$/u;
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
  readonly httpClient: typeof fetch | null;
  readonly logger: ((message: string) => void) | null;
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

/**
 * Whether a host, as written in the base URL, is a loopback host for plain `http`: `localhost`, a four-part
 * dotted-decimal `127.x.y.z`, or `[::1]`. The parsed `URL` would rewrite `127.1` and `[::ffff:127.0.0.1]` into
 * forms that look like loopback, so the raw text decides.
 */
function isLoopback(host: string): boolean {
  return host.toLowerCase() === 'localhost' || host === '[::1]' || LOOPBACK_V4.test(host);
}

/** The parts of a base URL as written, before the `URL` parser normalises them. */
interface RawUrl {
  readonly host: string;
  readonly port: string | null;
  readonly path: string;
  readonly hasUserinfo: boolean;
}

/** Splits a base URL's raw text into its authority and path, or returns null when it has no `scheme://`. */
function rawParts(candidate: string): RawUrl | null {
  const separator = candidate.indexOf('//');
  if (separator === -1) {
    return null;
  }
  const rest = candidate.slice(separator + 2);
  const end = rest.search(URL_DELIMITER);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const path = end === -1 ? '' : rest.slice(end);
  const at = authority.lastIndexOf('@');
  const hostPort = authority.slice(at + 1);
  const portMatch = PORT_SUFFIX.exec(hostPort);
  return {
    host: portMatch === null ? hostPort : hostPort.slice(0, portMatch.index),
    port: portMatch?.groups?.['port'] ?? null,
    path,
    hasUserinfo: at !== -1,
  };
}

/** The refusal of a path whose last segment is exactly `v1`. */
function v1PathProblem(candidate: string, path: string): string | null {
  if (!path.startsWith('/')) {
    return null;
  }
  return path.slice(1).split('/').at(-1) === 'v1'
    ? `The base URL ${candidate} points at API v1, which this SDK doesn't support. Use /v1.1 instead, for example ${LIVE_BASE_URL}.`
    : null;
}

/** The refusal of a base URL's path: none, an empty one, an empty segment, or a last segment of `v1`. */
function pathProblem(candidate: string, path: string): string | null {
  if (path === '' || path === '/' || !path.startsWith('/')) {
    return `The base URL ${candidate} has no path. Include the API version, for example ${LIVE_BASE_URL}.`;
  }
  const segments = path.slice(1).split('/');
  if (segments.includes('')) {
    return 'The base URL has an empty path segment (//).';
  }
  return v1PathProblem(candidate, path);
}

/**
 * The refusal of a base URL whose raw path the `URL` parser would normalise into another path: a backslash is
 * read as a slash, and dot segments (including percent-encoded ones) are resolved before `fetch` sends the URL.
 */
function normalisedPathProblem(
  candidate: string,
  rawPath: string,
  parsedPathname: string,
): string | null {
  const v1 = v1PathProblem(candidate, parsedPathname);
  if (v1 !== null) {
    return v1;
  }
  if (candidate.includes('\\')) {
    return 'The base URL must use forward slashes, not backslashes.';
  }
  if (
    rawPath
      .slice(1)
      .split('/')
      .some((segment) => DOT_SEGMENT.test(segment))
  ) {
    return 'The base URL path must not contain dot segments; the SDK never resolves them.';
  }
  return null;
}

/** The refusal of a base URL's host and port as written: an empty or non-ASCII host, or an empty port or one outside 1 to 65535. */
function hostProblem(raw: RawUrl): string | null {
  if (raw.host === '') {
    return 'The base URL has no host.';
  }
  if (NON_ASCII_HOST.test(raw.host)) {
    return 'The base URL host must be ASCII; write an internationalised name in its xn-- form.';
  }
  if (raw.port === '') {
    return 'The base URL has an empty port. Write a port from 1 to 65535, or leave out the colon.';
  }
  if (raw.port !== null && !(Number(raw.port) >= 1 && Number(raw.port) <= 65_535)) {
    return 'The base URL port must be from 1 to 65535.';
  }
  return null;
}

/**
 * Validates an origin plus version path, as written: it is never trimmed or normalised (CONTRACT.md, "Requests").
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
  if (EDGE_WHITESPACE.test(baseUrl)) {
    throw configurationError(
      'The base URL has leading or trailing whitespace, which the SDK never trims.',
    );
  }
  if (SPACE_OR_CONTROL_PATTERN.test(baseUrl)) {
    throw configurationError('The base URL must not contain whitespace or control characters.');
  }
  const candidate = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch (error) {
    throw makeError(ConfigurationError, "The base URL isn't a valid URL.", {}, error);
  }
  const raw = rawParts(candidate);
  if (raw === null || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    throw configurationError('The base URL must be an https URL, except to a loopback host.');
  }
  if (raw.hasUserinfo || parsed.username !== '' || parsed.password !== '') {
    throw configurationError(
      'The base URL must not hold a user name or password; the API key goes in the apiKey argument.',
    );
  }
  if (candidate.includes('?') || candidate.includes('#')) {
    throw configurationError('The base URL must not have a query or a fragment.');
  }
  const problem =
    hostProblem(raw) ??
    pathProblem(candidate, raw.path) ??
    normalisedPathProblem(candidate, raw.path, parsed.pathname);
  if (problem !== null) {
    throw configurationError(problem);
  }
  if (parsed.protocol === 'http:' && !isLoopback(raw.host)) {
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
  if (isBrowser()) {
    throw configurationError(
      'This SDK is server-side only and does not run in a browser: an API key must never reach the browser.',
    );
  }
  rejectUnknownClientOptions(options);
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
