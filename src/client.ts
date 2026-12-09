import type { Environment } from './enums.ts';
import { RateLimitError } from './errors/api.ts';
import { ConfigurationError } from './errors/base.ts';
import { Call, SearchState } from './internal/call.ts';
import {
  type ClientConfig,
  makeConfig,
  validateCoordinates,
  validateIdempotencyKey,
  validateInteger,
  validateSearchId,
  validateTerms,
} from './internal/config.ts';
import {
  POLL_GAPS,
  POLL_INTERVAL,
  REQUEST_TIMEOUT_OTHER,
  REQUEST_TIMEOUT_SYNC_POST,
  START_SEARCH_CONFLICT_BUDGET,
  WAIT_TIMEOUT,
} from './internal/defaults.ts';
import { readEnvironment } from './internal/environment.ts';
import { registerClient } from './internal/inspect.ts';
import { makeError } from './internal/make-error.ts';
import { Bound } from './internal/policy.ts';
import { isSeams, realSeams, type Seams, seamsKey } from './internal/seams.ts';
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

function seamsOf(options: ClientOptions): Seams {
  const given: unknown = Reflect.get(options, seamsKey);
  return isSeams(given) ? given : realSeams();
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
  readonly #transport: Transport;
  #closed = false;

  /**
   * Creates a client. The key is never read from the environment implicitly; use {@link AlsoAskedClient.fromEnv}
   * for that.
   *
   * @param apiKey - The API key, `aa-live-…` or `aa-sandbox-…`.
   * @param options - Client options; every one has a default.
   * @throws {@link ConfigurationError} for an empty key, a key with whitespace or control characters, an
   * unknown prefix without `baseUrl`, or an `environment` that doesn't match the key.
   */
  constructor(apiKey: string, options?: ClientOptions) {
    const given = options ?? {};
    this.#config = makeConfig(apiKey, given);
    this.#transport = new Transport(this.#config, seamsOf(given));
    registerClient(this, { baseUrl: this.#config.baseUrl });
  }

  /**
   * Creates a client from `ALSOASKED_API_KEY` and, if set, `ALSOASKED_BASE_URL`. A `baseUrl` option wins over the
   * variable.
   *
   * @param options - Client options; every one has a default.
   * @returns The client.
   * @throws {@link ConfigurationError} when `ALSOASKED_API_KEY` is unset or invalid.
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
    const baseUrl = readEnvironment('ALSOASKED_BASE_URL');
    const withBase =
      given.baseUrl === undefined && baseUrl !== undefined && baseUrl !== ''
        ? { ...given, baseUrl }
        : given;
    return new AlsoAskedClient(key, withBase);
  }

  /**
   * `live` or `sandbox`, from the key or the `environment` option; `null` when a custom `baseUrl` and an
   * unrecognised key prefix leave it unknown.
   */
  get environment(): Environment | null {
    return this.#config.environment;
  }

  /** Releases what the client created; optional, and the client can't be used afterwards. */
  close(): void {
    this.#closed = true;
  }

  /**
   * Gets the account the API key belongs to.
   *
   * @remarks
   * Under the defaults it can block for about 2.5 minutes to the last response headers; pass a `signal` to bound
   * it.
   *
   * @param options - `signal` cancels the call.
   * @returns The account, with `meta`.
   */
  async getAccount(options?: { readonly signal?: AbortSignal | undefined }): Promise<Account> {
    const call = this.#call('GET', '/account', options?.signal);
    const { reply, meta } = await this.#transport.request(call);
    return readAccount(this.#transport.errors, call, reply, meta);
  }

  /**
   * Gets one page of the search history, newest first.
   *
   * @param options - `page` (server default 1), `count` (server default 10, 1 to 100) and `signal`.
   * @returns The page, with `meta.rateLimit` for pacing.
   */
  async listSearches(options?: {
    /** The page number; the server's default is 1. */
    readonly page?: number | undefined;
    /** Searches per page, 1 to 100; the server's default is 10. */
    readonly count?: number | undefined;
    /** Cancels the call. */
    readonly signal?: AbortSignal | undefined;
  }): Promise<SearchPage> {
    validateInteger('page', options?.page);
    validateInteger('count', options?.count);
    const query: string[] = [];
    if (options?.page !== undefined) {
      query.push(`page=${String(options.page)}`);
    }
    if (options?.count !== undefined) {
      query.push(`count=${String(options.count)}`);
    }
    const call = this.#call(
      'GET',
      `/search${query.length > 0 ? `?${query.join('&')}` : ''}`,
      options?.signal,
    );
    const { reply, meta } = await this.#transport.request(call);
    return readPage(this.#transport.errors, call, reply, meta);
  }

  /**
   * Gets a search by ID.
   *
   * @remarks
   * Reading a large search's body has no total bound except the `signal`.
   *
   * @param searchId - The search ID.
   * @param options - `signal` cancels the call.
   * @returns The search, with `meta`.
   * @throws {@link NotFoundError} when the search isn't in the search history.
   */
  async getSearch(
    searchId: string,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<Search> {
    const call = this.#call(
      'GET',
      `/search/${encodeURIComponent(validateSearchId(searchId))}`,
      options?.signal,
    );
    const { reply, meta } = await this.#transport.request(call);
    return readSearch(this.#transport.errors, call, reply, meta);
  }

  /**
   * Deletes a search from the search history.
   *
   * @param searchId - The search ID.
   * @param options - `signal` cancels the call.
   * @returns The DELETE response's metadata.
   */
  async deleteSearch(
    searchId: string,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<ResponseMeta> {
    const valid = validateSearchId(searchId);
    const call = this.#call('DELETE', `/search/${encodeURIComponent(valid)}`, options?.signal);
    call.deleteSearchId = valid;
    const { meta } = await this.#transport.request(call);
    return meta;
  }

  /**
   * Performs a search and waits until it is complete. Each unique term without stored results costs one credit
   * at depth 1 or 2 and four at depth 3, and `fresh` charges every term; on the sandbox every term costs sandbox
   * credits.
   *
   * @remarks
   * Unlike the API's operation, this waits: typically 15 to 30 seconds, and up to `waitTimeout` (20 minutes by
   * default). In a web request, use {@link AlsoAskedClient.startSearch} and a webhook. An `AbortSignal` can't be
   * read ahead of time, so to bound a search below about 100 seconds set `waitTimeout` or `requestTimeout`, or use
   * `startSearch` and `waitForSearch`, and pass your own `idempotencyKey`. Cancelling neither stops nor refunds the
   * search.
   *
   * If it raises `SearchOutcomeUnknownError`, the search may have been created and charged: to get it without
   * paying twice, call `performSearch` again with the same terms in the same order, the same options and
   * `idempotencyKey: error.idempotencyKey` before `error.retryBefore`.
   *
   * @param terms - One term or a non-empty list, sent in order and never trimmed or de-duplicated. The server
   * trims each term and merges terms that are then equal, so match queries by `query.term`.
   * @param options - The search inputs, `waitTimeout` and `signal`.
   * @returns The complete search (`success`, `no_results` or `error`).
   */
  async performSearch(
    terms: string | readonly string[],
    options?: SearchOptions & {
      /** The overall limit of the call, in milliseconds, including reading the final body. Default 1,200,000 ms. */
      readonly waitTimeout?: number | undefined;
      /** Cancels the call; it doesn't stop or refund the search. */
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<Search> {
    return await this.#performOrStart(terms, options ?? {}, true);
  }

  /**
   * Starts a search and returns at once, before it is complete. Each unique term without stored results costs
   * one credit at depth 1 or 2 and four at depth 3, and `fresh` charges every term; on the sandbox every term
   * costs sandbox credits.
   *
   * @remarks
   * Get the result from a webhook event or {@link AlsoAskedClient.waitForSearch}. If it raises
   * `SearchOutcomeUnknownError`, the search may have been created and charged: to get it without paying twice,
   * call `performSearch` again with the same terms in the same order, the same options and
   * `idempotencyKey: error.idempotencyKey` before `error.retryBefore`.
   *
   * @param terms - One term or a non-empty list, sent in order and never trimmed or de-duplicated.
   * @param options - The search inputs and `signal`.
   * @returns The search as created, usually still running.
   */
  async startSearch(
    terms: string | readonly string[],
    options?: SearchOptions & {
      /** Cancels the call; it doesn't stop or refund the search. */
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<Search> {
    return await this.#performOrStart(terms, options ?? {}, false);
  }

  /**
   * Waits until an existing search is complete.
   *
   * @remarks
   * Polls 5, 15, 35 and 75 seconds after the call starts, then every minute, up to `waitTimeout`.
   *
   * @param searchId - The search ID.
   * @param options - `waitTimeout` and `signal`.
   * @returns The complete search.
   * @throws {@link SearchWaitTimeoutError} when `waitTimeout` passes while the search is still running.
   * @throws {@link SearchDeletedError} when the search is deleted.
   */
  async waitForSearch(
    searchId: string,
    options?: {
      /** The overall limit of the call, in milliseconds, including reading the final body. Default 1,200,000 ms. */
      readonly waitTimeout?: number | undefined;
      /** Cancels the wait; it doesn't stop the search. */
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<Search> {
    const valid = validateSearchId(searchId);
    const state = new SearchState('', { terms: [], options: {} }, this.#transport.seams.now());
    state.searchId = valid;
    const waitBound = new Bound(options?.waitTimeout ?? WAIT_TIMEOUT, () =>
      this.#transport.seams.monotonic(),
    );
    return await this.#wait(valid, state, waitBound, options?.signal, true);
  }

  /**
   * Yields every search in the search history, newest first, deleted ones included.
   *
   * @remarks
   * Items carry no `meta`; to pace a large walk, use {@link AlsoAskedClient.listSearches}. A 429 beyond
   * `maxRetryWait` raises `RateLimitError` with the `page` to resume from.
   *
   * @param options - `page` to start from, `count` per request (default 100) and `signal`.
   * @returns The searches.
   */
  async *iterateSearches(options?: {
    /** The page to start from; default 1. */
    readonly page?: number | undefined;
    /** Searches per request, 1 to 100; default 100. */
    readonly count?: number | undefined;
    /** Cancels the walk. */
    readonly signal?: AbortSignal | undefined;
  }): AsyncIterableIterator<SearchSummary> {
    const count = options?.count ?? 100;
    let page = options?.page ?? 1;
    validateInteger('page', page);
    validateInteger('count', count);
    const seen = new Set<string>();
    let more = true;
    while (more) {
      let result: SearchPage;
      try {
        result = await this.listSearches({ page, count, signal: options?.signal });
      } catch (error) {
        if (error instanceof RateLimitError && error.page === undefined) {
          Object.defineProperty(error, 'page', { value: page, enumerable: true });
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
   * @returns The key.
   */
  newIdempotencyKey(): string {
    return validateIdempotencyKey(this.#transport.seams.newKey());
  }

  #call(method: string, path: string, signal: AbortSignal | undefined): Call {
    if (this.#closed) {
      throw makeError(ConfigurationError, 'The client is closed.');
    }
    const call = new Call(method, path);
    call.signal = signal;
    call.requestTimeout = this.#config.requestTimeout ?? REQUEST_TIMEOUT_OTHER;
    call.timeoutIsDefault = this.#config.requestTimeout === null;
    call.maxRetries = this.#config.maxRetries;
    call.maxRetryWait = this.#config.maxRetryWait;
    return call;
  }

  async #performOrStart(
    terms: string | readonly string[],
    options: SearchOptions & {
      readonly waitTimeout?: number | undefined;
      readonly signal?: AbortSignal | undefined;
    },
    wait: boolean,
  ): Promise<Search> {
    const values = validateTerms(terms);
    validateInteger('depth', options.depth);
    const key =
      options.idempotencyKey === undefined
        ? this.newIdempotencyKey()
        : validateIdempotencyKey(options.idempotencyKey);
    const coordinates = validateCoordinates(options.coordinates);
    const { signal, waitTimeout, ...inputs } = options;
    const { body, inputs: sent } = searchBody(values, {
      ...inputs,
      ...(coordinates === undefined ? {} : { coordinates }),
    });
    const { seams } = this.#transport;
    const state = new SearchState(key, sent, seams.now());
    state.asyncFirst = !wait || values.length > 1;
    const monotonic = (): number => seams.monotonic();
    const waitBound = new Bound(waitTimeout ?? WAIT_TIMEOUT, monotonic);
    const call = this.#call('POST', '/search', signal);
    call.isPost = true;
    call.body = body;
    call.idempotencyKey = key;
    call.searchState = state;
    call.asyncDecider = asyncDecider(waitBound);
    call.conflictBound = wait ? null : new Bound(START_SEARCH_CONFLICT_BUDGET, monotonic);
    call.waitBound = waitBound;
    call.requestTimeout =
      this.#config.requestTimeout ??
      (wait && values.length === 1 ? REQUEST_TIMEOUT_SYNC_POST : REQUEST_TIMEOUT_OTHER);
    const { reply, meta } = await this.#transport.request(call);
    const { search, finished } = startedSearch(
      this.#transport.errors,
      call,
      reply,
      meta,
      state,
      wait,
    );
    if (finished) {
      return search;
    }
    return await this.#wait(search.id, state, waitBound, signal, false);
  }

  async #wait(
    searchId: string,
    state: SearchState,
    waitBound: Bound,
    signal: AbortSignal | undefined,
    immediate: boolean,
  ): Promise<Search> {
    const { seams } = this.#transport;
    let pollIndex = 0;
    let first = immediate;
    let completed: Search | null = null;
    while (completed === null) {
      let gap = 0;
      if (first) {
        first = false;
      } else {
        gap = POLL_GAPS[pollIndex] ?? POLL_INTERVAL;
        pollIndex += 1;
      }
      await seams.sleep(Math.min(gap, waitBound.remaining()), signal);
      if (waitBound.expired()) {
        throw waitTimedOut(state, searchId);
      }
      const configured = this.#config.requestTimeout ?? REQUEST_TIMEOUT_OTHER;
      const call = this.#call('GET', `/search/${encodeURIComponent(searchId)}`, signal);
      call.requestTimeout = Math.min(configured, waitBound.remaining());
      call.searchState = state;
      call.searchId = searchId;
      call.idempotencyKey = state.idempotencyKey === '' ? null : state.idempotencyKey;
      call.poll = true;
      call.waitBound = waitBound;
      const { reply, meta } = await this.#transport.request(call);
      completed = polledSearch(this.#transport.errors, call, reply, meta, state);
    }
    return completed;
  }
}
