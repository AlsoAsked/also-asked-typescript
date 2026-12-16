import type { Environment } from './enums.ts';
import { RateLimitError } from './errors/api.ts';
import { ConfigurationError } from './errors/base.ts';
import {
  type CallLimits,
  rejectNullInputs,
  rejectUnknownOptions,
  validateCallLimits,
  validateCoordinates,
  validateIdempotencyKey,
  validateInteger,
  validateSearchId,
  validateSignal,
  validateTerms,
  validateWaitTimeout,
} from './internal/arguments.ts';
import { type RequestInput, requestSpec, SearchCall, SearchState } from './internal/call.ts';
import { type ClientConfig, makeConfig } from './internal/config.ts';
import {
  ITERATE_SEARCHES_COUNT,
  POLL_GAPS,
  POLL_INTERVAL,
  REQUEST_TIMEOUT_OTHER,
  REQUEST_TIMEOUT_SYNC_POST,
  START_SEARCH_CONFLICT_BUDGET,
  WAIT_TIMEOUT,
} from './internal/defaults.ts';
import { readEnvironment } from './internal/environment.ts';
import { makeError, setFields } from './internal/make-error.ts';
import { Bound, boundedDelay } from './internal/policy.ts';
import { RequestErrors } from './internal/request-errors.ts';
import { RetryLoop } from './internal/retry-loop.ts';
import { realSeams, type Seams } from './internal/seams.ts';
import {
  asyncDecider,
  polledSearch,
  readAccount,
  readPage,
  readSearch,
  searchBody,
  startedSearch,
  waitTimedOut,
} from './internal/search-flow.ts';
import { Transport } from './internal/transport.ts';
import type { Account, ResponseMeta, Search, SearchPage, SearchSummary } from './models.ts';
import type { ClientOptions, SearchOptions } from './options.ts';

/** The seams the next constructed client takes, handed over by {@link withSeams} and nothing else. */
let pendingSeams: Seams | undefined;

const SEARCH_OPTION_NAMES = [
  'language',
  'region',
  'depth',
  'fresh',
  'notifyWebhooks',
  'coordinates',
  'idempotencyKey',
  'waitTimeout',
  'signal',
  'requestTimeout',
  'maxRetries',
  'maxRetryWait',
] as const;

/**
 * Runs a function that constructs a client, so that client takes replacement clocks, timers and randomness.
 * Internal: only tests import it, and the package entry points don't export it.
 *
 * @param seams - The seams to use in place of the real ones.
 * @param build - Constructs the client, with `new AlsoAskedClient(...)` or `AlsoAskedClient.fromEnv(...)`.
 * @returns What `build` returned.
 */
export function withSeams<T>(seams: Seams, build: () => T): T {
  pendingSeams = seams;
  try {
    return build();
  } finally {
    pendingSeams = undefined;
  }
}

/**
 * The client for the AlsoAsked API.
 *
 * @remarks
 * A client is immutable after construction and safe to share. Live or sandbox is inferred from the key's prefix
 * (`aa-live-` or `aa-sandbox-`). The key never appears in a message, string or JSON form of the client or an
 * error. Server-side only: Node.js, Bun, Deno and Cloudflare Workers.
 *
 * @public
 */
export class AlsoAskedClient {
  readonly #config: ClientConfig;
  readonly #seams: Seams;
  readonly #errors: RequestErrors;
  readonly #loop: RetryLoop;

  /**
   * Creates a client. The key is never read from the environment implicitly; use {@link AlsoAskedClient.fromEnv}
   * for that.
   *
   * @param apiKey - The API key, `aa-live-…` or `aa-sandbox-…`.
   * @param options - Client options; every one has a default.
   * @throws {@link ConfigurationError} for an empty key, a key with whitespace, control or non-ASCII
   * characters, an unknown prefix without `baseUrl`, an `environment` that doesn't match the key, a `baseUrl` the
   * SDK refuses, or a negative, `NaN` or infinite `maxRetries`, `maxRetryWait` or `requestTimeout`.
   *
   * @example
   * ```ts
   * const client = new AlsoAskedClient('aa-sandbox-…', { maxRetries: 3, requestTimeout: 60_000 });
   * ```
   */
  constructor(apiKey: string, options?: ClientOptions) {
    const given = options ?? {};
    const seams = pendingSeams ?? realSeams();
    pendingSeams = undefined;
    this.#config = makeConfig(apiKey, given);
    seams.observeConfig?.(this.#config);
    this.#seams = seams;
    this.#errors = new RequestErrors(this.#config.apiKey);
    this.#loop = new RetryLoop(
      new Transport(this.#config, seams),
      this.#errors,
      seams,
      this.#config.logger,
    );
  }

  /**
   * Creates a client from `ALSOASKED_API_KEY` and, if set, `ALSOASKED_BASE_URL`. A `baseUrl` option wins over the
   * variable.
   *
   * @param options - Client options; every one has a default.
   * @returns The client.
   * @throws {@link ConfigurationError} when `ALSOASKED_API_KEY` is unset or invalid.
   * @example
   * ```ts
   * const client = AlsoAskedClient.fromEnv();
   * ```
   */
  static fromEnv(options?: ClientOptions): AlsoAskedClient {
    const key = readEnvironment('ALSOASKED_API_KEY');
    if (key === undefined || key === '') {
      throw makeError(
        ConfigurationError,
        'The environment variable ALSOASKED_API_KEY is not set. Create a key at https://alsoasked.com/developer/keys.',
      );
    }
    const given = options ?? {};
    if (given.baseUrl !== undefined) {
      return new AlsoAskedClient(key, given);
    }
    const baseUrl = readEnvironment('ALSOASKED_BASE_URL');
    const withBase = baseUrl === undefined || baseUrl === '' ? given : { ...given, baseUrl };
    return new AlsoAskedClient(key, withBase);
  }

  /**
   * `live` or `sandbox`, from the key or the `environment` option; `null` when a custom `baseUrl` and an
   * unrecognised key prefix leave it unknown.
   */
  get environment(): Environment | null {
    return this.#config.environment;
  }

  /**
   * Gets the account the API key belongs to.
   *
   * @remarks
   * Under the defaults it can block for about 2.5 minutes to the last response headers; pass a `signal` to bound
   * it.
   *
   * @param options - `signal` cancels the call; `requestTimeout`, `maxRetries` and `maxRetryWait` override the
   * client's limits for this call.
   * @returns The account, with `meta`.
   * @example
   * ```ts
   * const account = await client.getAccount();
   * console.log(`${account.credits} credits left`);
   * ```
   */
  async getAccount(options?: {
    /** Cancels the call. */
    readonly signal?: AbortSignal | undefined;
    /** The limit for each attempt of this call, in milliseconds; the client's `requestTimeout` when unset. */
    readonly requestTimeout?: number | undefined;
    /** Retries of each request of this call; the client's `maxRetries` when unset. */
    readonly maxRetries?: number | undefined;
    /** The longest 429 `Retry-After` this call sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
    readonly maxRetryWait?: number | undefined;
  }): Promise<Account> {
    rejectUnknownOptions(options, ['signal', 'requestTimeout', 'maxRetries', 'maxRetryWait']);
    const limits = validateCallLimits(options ?? {});
    const outcome = await this.#send(
      {
        method: 'GET',
        path: '/account',
        signal: options?.signal,
      },
      limits,
    );
    return readAccount(this.#errors, outcome);
  }

  /**
   * Gets one page of the search history, newest first.
   *
   * @remarks
   * Under the defaults it can block for about 2.5 minutes to the last response headers; pass a `signal` to bound
   * it.
   *
   * @param options - `page` (server default 1), `count` (server default 10, 1 to 100), `signal` and the per-call
   * limit overrides.
   * @returns The page, with `meta.rateLimit` for pacing.
   * @example
   * ```ts
   * const page = await client.listSearches({ page: 1, count: 20 });
   * for (const search of page.results) {
   *   console.log(search.id, search.status);
   * }
   * ```
   */
  async listSearches(options?: {
    /** The page number; the server's default is 1. */
    readonly page?: number | undefined;
    /** Searches per page, 1 to 100; the server's default is 10. */
    readonly count?: number | undefined;
    /** Cancels the call. */
    readonly signal?: AbortSignal | undefined;
    /** The limit for each attempt of the call, in milliseconds; the client's `requestTimeout` when unset. */
    readonly requestTimeout?: number | undefined;
    /** Retries of each request of the call; the client's `maxRetries` when unset. */
    readonly maxRetries?: number | undefined;
    /** The longest 429 `Retry-After` the call sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
    readonly maxRetryWait?: number | undefined;
  }): Promise<SearchPage> {
    rejectUnknownOptions(options, [
      'page',
      'count',
      'signal',
      'requestTimeout',
      'maxRetries',
      'maxRetryWait',
    ]);
    const limits = validateCallLimits(options ?? {});
    validateInteger('page', options?.page);
    validateInteger('count', options?.count);
    const query: string[] = [];
    if (options?.page !== undefined) {
      query.push(`page=${String(options.page)}`);
    }
    if (options?.count !== undefined) {
      query.push(`count=${String(options.count)}`);
    }
    const outcome = await this.#send(
      {
        method: 'GET',
        path: '/search',
        query: query.length > 0 ? `?${query.join('&')}` : '',
        signal: options?.signal,
      },
      limits,
    );
    return readPage(this.#errors, outcome);
  }

  /**
   * Gets a search by ID.
   *
   * @remarks
   * Under the defaults it can block for about 2.5 minutes to the last response headers, and reading a large
   * search's body has no total bound except the `signal`.
   *
   * @param searchId - The search ID.
   * @param options - `signal` cancels the call; `requestTimeout`, `maxRetries` and `maxRetryWait` override the
   * client's limits for this call.
   * @returns The search, with `meta`.
   * @throws {@link NotFoundError} when the search isn't in the search history.
   * @example
   * ```ts
   * const search = await client.getSearch('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba');
   * console.log(search.isComplete);
   * ```
   */
  async getSearch(
    searchId: string,
    options?: {
      /** Cancels the call. */
      readonly signal?: AbortSignal | undefined;
      /** The limit for each attempt of this call, in milliseconds; the client's `requestTimeout` when unset. */
      readonly requestTimeout?: number | undefined;
      /** Retries of each request of this call; the client's `maxRetries` when unset. */
      readonly maxRetries?: number | undefined;
      /** The longest 429 `Retry-After` this call sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
      readonly maxRetryWait?: number | undefined;
    },
  ): Promise<Search> {
    rejectUnknownOptions(options, ['signal', 'requestTimeout', 'maxRetries', 'maxRetryWait']);
    const limits = validateCallLimits(options ?? {});
    const outcome = await this.#send(
      {
        method: 'GET',
        path: `/search/${encodeURIComponent(validateSearchId(searchId))}`,
        signal: options?.signal,
      },
      limits,
    );
    return readSearch(this.#errors, outcome);
  }

  /**
   * Deletes a search from the search history.
   *
   * @remarks
   * Under the defaults it can block for about 2.5 minutes to the last response headers; pass a `signal` to bound
   * it.
   *
   * @param searchId - The search ID.
   * @param options - `signal` cancels the call; `requestTimeout`, `maxRetries` and `maxRetryWait` override the
   * client's limits for this call.
   * @returns The DELETE response's metadata.
   * @example
   * ```ts
   * await client.deleteSearch('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba');
   * ```
   */
  async deleteSearch(
    searchId: string,
    options?: {
      /** Cancels the call. */
      readonly signal?: AbortSignal | undefined;
      /** The limit for each attempt of this call, in milliseconds; the client's `requestTimeout` when unset. */
      readonly requestTimeout?: number | undefined;
      /** Retries of each request of this call, including its confirming GET; the client's `maxRetries` when unset. */
      readonly maxRetries?: number | undefined;
      /** The longest 429 `Retry-After` this call sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
      readonly maxRetryWait?: number | undefined;
    },
  ): Promise<ResponseMeta> {
    rejectUnknownOptions(options, ['signal', 'requestTimeout', 'maxRetries', 'maxRetryWait']);
    const limits = validateCallLimits(options ?? {});
    const valid = validateSearchId(searchId);
    const { meta } = await this.#send(
      {
        method: 'DELETE',
        path: `/search/${encodeURIComponent(valid)}`,
        deleteSearchId: valid,
        signal: options?.signal,
      },
      limits,
    );
    return meta;
  }

  /**
   * Performs a search and waits until it is complete. Each unique term without stored results costs one credit
   * at depth 1 or 2 and four at depth 3, and `fresh` charges every term; on the sandbox every term costs sandbox
   * credits.
   *
   * @remarks
   * Unlike the API's operation, this waits: typically 15 to 30 seconds, and up to `waitTimeout` (20 minutes by
   * default). Its POST alone can block for about 4.2 minutes to the last response headers with one term. In a web
   * request, use {@link AlsoAskedClient.startSearch} and a webhook. An `AbortSignal` can't be
   * read ahead of time, so to bound a search below about 100 seconds set `waitTimeout` or `requestTimeout`, or use
   * `startSearch` and `waitForSearch`, and pass your own `idempotencyKey`: a key the SDK generated is lost on
   * cancellation unless you read or supplied it. Cancelling neither stops nor refunds the
   * search.
   *
   * If it raises `SearchOutcomeUnknownError`, the search may have been created and charged: to get it without
   * paying twice, call `performSearch` again with the same terms in the same order, the same options and
   * `idempotencyKey: error.idempotencyKey` before `error.retryBefore`.
   *
   * Once the search exists, an error from a poll (a `ServerError`, `RateLimitError`, `APIConnectionError` or any
   * other) has `searchId`, `retryable` false and a message that says so: the search was created and charged, so call
   * {@link AlsoAskedClient.waitForSearch} with its ID and don't perform it again. A `NotFoundError` has the same
   * `retryable` but keeps its own message, since the search is gone. The same failure from
   * `waitForSearch` keeps the class's own `retryable`.
   *
   * @param terms - One term or a non-empty list, sent in order and never trimmed or de-duplicated. Identical terms
   * are a `ValidationError` from the server (422); it trims each term and merges only terms that have then become
   * equal, so match queries by `query.term`.
   * @param options - The search inputs, `waitTimeout`, `signal` and the per-call `requestTimeout`, `maxRetries` and
   * `maxRetryWait` overrides.
   * @returns The complete search (`success`, `no_results` or `error`).
   * @example
   * ```ts
   * const search = await client.performSearch('how to brew coffee', { language: 'en', region: 'gb' });
   * for (const query of search.queries) {
   *   console.log(query.term, [...query.resultsDepthFirst()].length);
   * }
   * ```
   */
  async performSearch(
    terms: string | readonly string[],
    options?: SearchOptions & {
      /** The overall limit of the call, in milliseconds, including reading the final body. Default 1,200,000 ms. */
      readonly waitTimeout?: number | undefined;
      /** Cancels the call; it doesn't stop or refund the search. */
      readonly signal?: AbortSignal | undefined;
      /** The limit for each attempt of the call, in milliseconds; the client's `requestTimeout` when unset. */
      readonly requestTimeout?: number | undefined;
      /** Retries of each request of the call, including its polls; the client's `maxRetries` when unset. */
      readonly maxRetries?: number | undefined;
      /** The longest 429 `Retry-After` the call sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
      readonly maxRetryWait?: number | undefined;
    },
  ): Promise<Search> {
    return await this.#performOrStart(terms, options ?? {}, 'perform');
  }

  /**
   * Starts a search and returns at once, before it is complete. Each unique term without stored results costs
   * one credit at depth 1 or 2 and four at depth 3, and `fresh` charges every term; on the sandbox every term
   * costs sandbox credits.
   *
   * @remarks
   * Under the defaults it can block for about 2.8 minutes to the last response headers (the POST's retries, and up
   * to 15 seconds of 409 retries). It has no wait bound of its own: `maxRetries`, `maxRetryWait` and that 409 budget
   * bound it. Get the result from a webhook event or {@link AlsoAskedClient.waitForSearch}.
   * Cancelling neither stops nor refunds the search, and a key the SDK generated is lost on cancellation unless you
   * read or supplied it: pass your own `idempotencyKey`. If it raises
   * `SearchOutcomeUnknownError`, the search may have been created and charged: to get it without paying twice,
   * call `performSearch` again with the same terms in the same order, the same options and
   * `idempotencyKey: error.idempotencyKey` before `error.retryBefore`.
   * A `waitTimeout` isn't an option of this call; JavaScript callers that pass one have it ignored, because a
   * started search has no wait bound.
   *
   * @param terms - One term or a non-empty list, sent in order and never trimmed or de-duplicated.
   * @param options - The search inputs, `signal` and the per-call `requestTimeout`, `maxRetries` and `maxRetryWait`
   * overrides.
   * @returns The search as created, usually still running.
   * @example
   * ```ts
   * const key = client.newIdempotencyKey(); // Store it before the call, so a retry can send it again.
   * const search = await client.startSearch(['espresso', 'moka pot'], { idempotencyKey: key });
   * console.log(search.id, search.status);
   * ```
   */
  async startSearch(
    terms: string | readonly string[],
    options?: SearchOptions & {
      /** Cancels the call; it doesn't stop or refund the search. */
      readonly signal?: AbortSignal | undefined;
      /** The limit for each attempt of the call, in milliseconds; the client's `requestTimeout` when unset. */
      readonly requestTimeout?: number | undefined;
      /** Retries of each request of the call; the client's `maxRetries` when unset. */
      readonly maxRetries?: number | undefined;
      /** The longest 429 `Retry-After` the call sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
      readonly maxRetryWait?: number | undefined;
    },
  ): Promise<Search> {
    return await this.#performOrStart(terms, options ?? {}, 'start');
  }

  /**
   * Waits until an existing search is complete.
   *
   * @remarks
   * Sends the first GET at once, then waits 5, 10, 20 and 40 seconds between polls, each counted from the previous
   * response, and then a minute at a time, up to `waitTimeout` (20 minutes by default). `waitTimeout` doesn't cap
   * the first GET's time to headers or its body read, so a `waitTimeout` of 0 still reads the search once.
   *
   * @param searchId - The search ID.
   * @param options - `waitTimeout`, `signal` and the per-call `requestTimeout`, `maxRetries` and `maxRetryWait`
   * overrides.
   * @returns The complete search.
   * @throws {@link SearchWaitTimeoutError} when `waitTimeout` passes while the search is still running.
   * @throws {@link SearchDeletedError} when the search is deleted.
   * @example
   * ```ts
   * const search = await client.waitForSearch('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba', { waitTimeout: 300_000 });
   * console.log(search.status);
   * ```
   */
  async waitForSearch(
    searchId: string,
    options?: {
      /** The overall limit of the call, in milliseconds, including reading the final body. Default 1,200,000 ms. */
      readonly waitTimeout?: number | undefined;
      /** Cancels the wait; it doesn't stop the search. */
      readonly signal?: AbortSignal | undefined;
      /** The limit for each attempt of the wait, in milliseconds; the client's `requestTimeout` when unset. */
      readonly requestTimeout?: number | undefined;
      /** Retries of each request of the wait; the client's `maxRetries` when unset. */
      readonly maxRetries?: number | undefined;
      /** The longest 429 `Retry-After` the wait sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
      readonly maxRetryWait?: number | undefined;
    },
  ): Promise<Search> {
    rejectUnknownOptions(options, [
      'waitTimeout',
      'signal',
      'requestTimeout',
      'maxRetries',
      'maxRetryWait',
    ]);
    const limits = validateCallLimits(options ?? {});
    const valid = validateSearchId(searchId);
    validateSignal(options?.signal);
    const waitTimeout = validateWaitTimeout(options?.waitTimeout);
    const state = SearchState.resume(valid, this.#seams.now());
    const waitBound = new Bound(waitTimeout ?? WAIT_TIMEOUT, () => this.#seams.monotonic());
    return await this.#wait(valid, state, waitBound, options?.signal, true, limits);
  }

  /**
   * Yields every search in the search history, newest first, deleted ones included.
   *
   * @remarks
   * Each request can block for about 2.5 minutes to the last response headers; `signal` bounds the walk. Items
   * carry no `meta`; to pace a large walk, use {@link AlsoAskedClient.listSearches}. A 429 beyond
   * `maxRetryWait` raises `RateLimitError` with the `page` to resume from.
   *
   * @param options - `page` to start from, `count` per request (default 100), `signal` and the per-call limit
   * overrides.
   * @returns The searches.
   * @example
   * ```ts
   * for await (const summary of client.iterateSearches({ count: 50 })) {
   *   console.log(summary.id);
   * }
   * ```
   */
  iterateSearches(options?: {
    /** The page to start from; default 1. */
    readonly page?: number | undefined;
    /** Searches per request, 1 to 100; default 100. */
    readonly count?: number | undefined;
    /** Cancels the walk. */
    readonly signal?: AbortSignal | undefined;
    /** The limit for each attempt of each page, in milliseconds; the client's `requestTimeout` when unset. */
    readonly requestTimeout?: number | undefined;
    /** Retries of each page request of the walk; the client's `maxRetries` when unset. */
    readonly maxRetries?: number | undefined;
    /** The longest 429 `Retry-After` each page sleeps through, in milliseconds; the client's `maxRetryWait` when unset. */
    readonly maxRetryWait?: number | undefined;
  }): AsyncIterableIterator<SearchSummary> {
    rejectUnknownOptions(options, [
      'page',
      'count',
      'signal',
      'requestTimeout',
      'maxRetries',
      'maxRetryWait',
    ]);
    const limits = validateCallLimits(options ?? {});
    const page = options?.page;
    const count = options?.count;
    validateInteger('page', page);
    validateInteger('count', count);
    validateSignal(options?.signal);
    return this.#walkSearches(page ?? 1, count ?? ITERATE_SEARCHES_COUNT, options?.signal, limits);
  }

  async *#walkSearches(
    firstPage: number,
    count: number,
    signal: AbortSignal | undefined,
    limits: CallLimits,
  ): AsyncIterableIterator<SearchSummary> {
    let page = firstPage;
    const seen = new Set<string>();
    let more = true;
    while (more) {
      let result: SearchPage;
      try {
        result = await this.listSearches({ page, count, signal, ...limits });
      } catch (error) {
        if (error instanceof RateLimitError && error.page === undefined) {
          setFields(error, { page });
        }
        throw error;
      }
      for (const item of result.results) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          yield item;
        }
      }
      more = result.results.length > 0 && result.results.length >= count;
      page += 1;
    }
  }

  /**
   * Creates an idempotency key (a UUID v4) to store before the call, so a retry can send it again.
   *
   * @remarks
   * It sends nothing.
   *
   * @returns The key.
   * @example
   * ```ts
   * const key = client.newIdempotencyKey();
   * ```
   */
  newIdempotencyKey(): string {
    return validateIdempotencyKey(this.#seams.newKey());
  }

  /** Sends a request with the call's overrides, or the client's limits, for whatever the call doesn't set. */
  async #send(input: RequestInput, limits: CallLimits = {}): ReturnType<RetryLoop['request']> {
    validateSignal(input.signal);
    const requestTimeout = limits.requestTimeout ?? this.#config.requestTimeout;
    return await this.#loop.request(
      requestSpec(
        {
          requestTimeout: requestTimeout ?? REQUEST_TIMEOUT_OTHER,
          timeoutIsDefault: requestTimeout === null,
          maxRetries: limits.maxRetries ?? this.#config.maxRetries,
          maxRetryWait: limits.maxRetryWait ?? this.#config.maxRetryWait,
        },
        input,
      ),
    );
  }

  async #performOrStart(
    terms: string | readonly string[],
    options: SearchOptions & {
      readonly waitTimeout?: number | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly requestTimeout?: number | undefined;
      readonly maxRetries?: number | undefined;
      readonly maxRetryWait?: number | undefined;
    },
    mode: 'perform' | 'start',
  ): Promise<Search> {
    const waiting = mode === 'perform';
    rejectUnknownOptions(options, SEARCH_OPTION_NAMES);
    const { signal, waitTimeout, requestTimeout, maxRetries, maxRetryWait, ...rest } = options;
    const limits = validateCallLimits({ requestTimeout, maxRetries, maxRetryWait });
    rejectNullInputs(options);
    const values = validateTerms(terms);
    validateInteger('depth', options.depth);
    const key =
      options.idempotencyKey === undefined
        ? this.newIdempotencyKey()
        : validateIdempotencyKey(options.idempotencyKey);
    const coordinates = validateCoordinates(options.coordinates);
    // Only a call that waits has a wait timeout; `startSearch` ignores one passed from JavaScript.
    const waitLimit = waiting ? validateWaitTimeout(waitTimeout) : undefined;
    const { body, inputs: sent } = searchBody(values, {
      ...rest,
      ...(coordinates === undefined ? {} : { coordinates }),
    });
    const seams = this.#seams;
    const state = SearchState.start(key, sent, seams.now(), !waiting || values.length > 1);
    const monotonic = (): number => seams.monotonic();
    const waitBound = new Bound(waitLimit ?? WAIT_TIMEOUT, monotonic);
    const configuredTimeout = limits.requestTimeout ?? this.#config.requestTimeout;
    const outcome = await this.#send(
      {
        method: 'POST',
        path: '/search',
        body,
        idempotencyKey: key,
        search: SearchCall.post(
          state,
          asyncDecider(waitBound),
          waiting ? null : new Bound(START_SEARCH_CONFLICT_BUDGET, monotonic),
        ),
        // `startSearch` has no wait bound: `maxRetries`, `maxRetryWait` and its 409 budget bound it.
        waitBound: waiting ? waitBound : null,
        signal,
        requestTimeout:
          configuredTimeout ??
          (waiting && values.length === 1 ? REQUEST_TIMEOUT_SYNC_POST : REQUEST_TIMEOUT_OTHER),
        timeoutIsDefault:
          limits.requestTimeout === undefined && this.#config.requestTimeout === null,
      },
      limits,
    );
    const { search, finished } = startedSearch(this.#errors, outcome, state, waiting);
    if (finished) {
      return search;
    }
    return await this.#wait(search.id, state, waitBound, signal, false, limits);
  }

  /** Polls a search the state knows until it is complete; the first poll comes at once or after the first gap. */
  async #wait(
    searchId: string,
    state: SearchState,
    waitBound: Bound,
    signal: AbortSignal | undefined,
    pollFirstAtOnce: boolean,
    limits: CallLimits,
  ): Promise<Search> {
    const seams = this.#seams;
    let pollIndex = 0;
    let first = pollFirstAtOnce;
    let completed: Search | null = null;
    // The first GET of `waitForSearch` isn't capped by `waitTimeout`, so a zero wait timeout still reads one search.
    let firstGet = pollFirstAtOnce;
    while (completed === null) {
      let gap = 0;
      if (first) {
        first = false;
      } else {
        gap = POLL_GAPS[pollIndex] ?? POLL_INTERVAL;
        pollIndex += 1;
      }
      if (!firstGet) {
        if (waitBound.expired()) {
          throw waitTimedOut(state, searchId, this.#config.apiKey);
        }
        const { sleep, cut } = boundedDelay(gap, [waitBound]);
        await seams.sleep(sleep, signal);
        if (cut) {
          throw waitTimedOut(state, searchId, this.#config.apiKey);
        }
      }
      const outcome = await this.#send(
        {
          method: 'GET',
          path: `/search/${encodeURIComponent(searchId)}`,
          search: SearchCall.pollOf(state),
          idempotencyKey: state.idempotencyKey,
          waitBound,
          firstAttemptUnbounded: firstGet,
          signal,
        },
        limits,
      );
      firstGet = false;
      completed = polledSearch(this.#errors, outcome, state);
    }
    return completed;
  }
}
