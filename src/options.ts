import type { Environment } from './enums.ts';
import type { Language, Region } from './locales.ts';
import type { Coordinates } from './models.ts';

/**
 * A `fetch`-compatible function: the SDK passes the full URL and the standard request options, and expects a
 * `Response`. The global `fetch` and custom wrappers satisfy it without any extra properties, so a wrapper does not
 * need the runtime's own `fetch` type (including Bun's `preconnect`).
 *
 * @public
 */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Options for `new AlsoAskedClient()` and `AlsoAskedClient.fromEnv()`. Leaving an option out, or passing
 * `undefined`, uses its default.
 *
 * @public
 */
export interface ClientOptions {
  /**
   * `live` or `sandbox`, checked against the key's prefix; a mismatch is a `ConfigurationError`. Inferred from
   * the key when unset.
   */
  readonly environment?: Environment | undefined;
  /**
   * The API's base URL, origin plus version path (for example `https://alsoaskedapi.com/v1.1`). Setting it turns
   * off the inference from the key. It is parsed with the standard URL parser; one trailing slash is removed from
   * its path. The scheme must be `https`, or `http` to a loopback host; userinfo, a query, a fragment, an empty path
   * or a last path segment of `v1` is a `ConfigurationError`.
   */
  readonly baseUrl?: string | undefined;
  /**
   * The total timeout for each attempt, in milliseconds: connecting, waiting for the response headers and reading
   * the body. A finite number above zero. Default 130,000 ms for every operation. On Node a value above 300,000 ms
   * needs an injected `fetch` with a custom undici Agent.
   */
  readonly requestTimeout?: number | undefined;
  /** Retries after no response, a 5xx or a 429; a non-negative integer, and `0` turns retries off. Default 2. */
  readonly maxRetries?: number | undefined;
  /**
   * The longest 429 `Retry-After`, in milliseconds, the SDK sleeps for before a retry; a finite number, and `0` is
   * valid. Default 60,000 ms. Under the defaults a call can block for several minutes; `0` leaves
   * that unchanged, because a timeout and a backoff cost as much as the sleep, and a larger value raises it (each
   * earlier attempt can take up to this plus one second).
   */
  readonly maxRetryWait?: number | undefined;
  /**
   * A `fetch`-compatible function to send requests with. It supplies only the transport: the SDK sets the URL,
   * headers, `redirect: 'manual'` and its own `AbortSignal` on every request.
   */
  readonly httpClient?: FetchLike | undefined;
  /**
   * An alias of `httpClient` for an injected `fetch`. Pass only one of `httpClient` and `fetch`; passing both is a
   * `ConfigurationError`.
   */
  readonly fetch?: FetchLike | undefined;
  /**
   * A logging hook for human-readable diagnostics. The SDK calls it synchronously with one string per request
   * attempt, retry or response, with delays in whole milliseconds; the message never contains the API key, a
   * webhook signing key, a request body or a response body. Exceptions it throws are caught and dropped. An async
   * logger is not awaited, and a rejection from its returned promise is dropped.
   */
  readonly logger?: ((message: string) => void) | undefined;
  /**
   * Allows the client to be constructed where a browser-like `window` and `document` exist, for tests in jsdom or
   * happy-dom. Off by default: an API key must never reach a browser. Never turn this on in browser code.
   */
  readonly dangerouslyAllowBrowser?: boolean | undefined;
  /** Text appended to the `User-Agent` after a space. */
  readonly userAgentSuffix?: string | undefined;
}

/**
 * The search inputs of `performSearch` and `startSearch`. Leaving an input out, or passing `undefined`,
 * leaves it to the server's default.
 *
 * @public
 */
export interface SearchOptions {
  /**
   * The language code, one of {@link (Language:variable)}'s values or a raw code. Codes are case-sensitive
   * (`zh-CN`, and `iw` for Hebrew). The server's default is `en`.
   */
  readonly language?: Language | undefined;
  /**
   * The region code, one of {@link (Region:variable)}'s values or a raw code. Codes are case-sensitive (`gb`,
   * not `GB`). The server's default is `us`.
   */
  readonly region?: Region | undefined;
  /**
   * How many levels of questions to fetch. Each unique term without stored results costs one credit at depth 1
   * or 2 and four at depth 3. The server's default is 2.
   */
  readonly depth?: number | undefined;
  /**
   * Whether to ignore stored results; `true` charges every term. The server's default is `false`.
   */
  readonly fresh?: boolean | undefined;
  /** Whether to send webhook events for the search. The server's default is `true`. */
  readonly notifyWebhooks?: boolean | undefined;
  /** A point to localise the search; both numbers must be finite. */
  readonly coordinates?: Coordinates | undefined;
  /**
   * The idempotency key. Pass a stored key for your own retries, a queue redelivery or a cron re-run, with the
   * same terms in the same order; a key reused for a different search gets `IdempotencyKeyMismatchError`.
   * Generated when unset.
   */
  readonly idempotencyKey?: string | undefined;
}

/**
 * The terms and options a `performSearch` or `startSearch` call sent, never headers: the type of
 * `SearchOutcomeUnknownError.searchInputs`.
 *
 * @remarks
 * To get the search without paying twice, call `performSearch` again with these terms in this order, these
 * options and `idempotencyKey: error.idempotencyKey` before `error.retryBefore`.
 *
 * @public
 */
export interface SearchInputs {
  /** The terms as sent, in order. */
  readonly terms: readonly string[];
  /** The search options as sent. */
  readonly options: SearchOptions;
}
