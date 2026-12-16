import type { Environment } from './enums.ts';
import type { Language, Region } from './locales.ts';
import type { Coordinates } from './models.ts';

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
   * off the inference from the key. Plain `http` is allowed only to a loopback host (`localhost`, `127.x.y.z` or
   * `[::1]`, as written). It is never trimmed: whitespace or control characters anywhere, a path that ends in
   * `/v1`, has an empty segment, a `.`/`..` segment (including percent-encoded forms) or a backslash, userinfo, a
   * query, a fragment, a non-ASCII host, an empty port or a port outside 1 to 65535 is a `ConfigurationError`.
   */
  readonly baseUrl?: string | undefined;
  /**
   * The limit for each attempt, in milliseconds, measured to the response headers; a finite number above zero.
   * Default 130,000 ms for a synchronous `performSearch` and 30,000 ms for everything else. On Node a value above
   * 300,000 ms needs an injected `fetch` with a custom undici Agent.
   */
  readonly requestTimeout?: number | undefined;
  /** Retries after no response, a 5xx or a 429; a non-negative integer, and `0` turns retries off. Default 2. */
  readonly maxRetries?: number | undefined;
  /**
   * The longest 429 `Retry-After`, in milliseconds, the SDK sleeps for before a retry; a finite number, and `0` is
   * valid. Default 60,000 ms. Under the defaults a call can block for about 2.5 minutes to the last response headers; `0` leaves
   * that unchanged, because a timeout and a backoff cost as much as the sleep, and a larger value raises it (each
   * earlier attempt can take up to this plus one second).
   */
  readonly maxRetryWait?: number | undefined;
  /**
   * A `fetch` to send requests with. It supplies only the transport: the SDK sets the URL, headers,
   * `redirect: 'manual'` and its own `AbortSignal` on every request.
   */
  readonly httpClient?: typeof fetch | undefined;
  /**
   * An alias of `httpClient` for an injected `fetch`. Pass only one of `httpClient` and `fetch`; passing both is a
   * `ConfigurationError`.
   */
  readonly fetch?: typeof fetch | undefined;
  /**
   * A logging hook for human-readable diagnostics. The SDK calls it synchronously with one string per request
   * attempt, retry or response; the message never contains the API key or a webhook signing key. Exceptions it
   * throws are not caught.
   */
  readonly logger?: ((message: string) => void) | undefined;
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
