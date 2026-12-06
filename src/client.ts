import type { Environment } from './enums.ts';
import type { Account, ResponseMeta, Search, SearchPage, SearchSummary } from './models.ts';
import type { ClientOptions, SearchOptions } from './options.ts';
import { notImplemented, rejectNotImplemented } from './stub.ts';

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
    throw notImplemented('new AlsoAskedClient()', apiKey, options);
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
    throw notImplemented('AlsoAskedClient.fromEnv()', options);
  }

  /** `live` or `sandbox`, from the key or the `environment` option. */
  get environment(): Environment {
    throw notImplemented('AlsoAskedClient.environment', this);
  }

  /** Releases what the client created; optional, and the client can't be used afterwards. */
  close(): void {
    throw notImplemented('AlsoAskedClient.close()', this);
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
    return await rejectNotImplemented('getAccount', this, options);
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
    return await rejectNotImplemented('listSearches', this, options);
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
    return await rejectNotImplemented('getSearch', this, searchId, options);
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
    return await rejectNotImplemented('deleteSearch', this, searchId, options);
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
    return await rejectNotImplemented('performSearch', this, terms, options);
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
    return await rejectNotImplemented('startSearch', this, terms, options);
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
    return await rejectNotImplemented('waitForSearch', this, searchId, options);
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
  iterateSearches(options?: {
    /** The page to start from; default 1. */
    readonly page?: number | undefined;
    /** Searches per request, 1 to 100; default 100. */
    readonly count?: number | undefined;
    /** Cancels the walk. */
    readonly signal?: AbortSignal | undefined;
  }): AsyncIterableIterator<SearchSummary> {
    throw notImplemented('iterateSearches', this, options);
  }

  /**
   * Creates an idempotency key (a UUID v4) to store before the call, so a retry can send it again.
   *
   * @returns The key.
   */
  newIdempotencyKey(): string {
    throw notImplemented('newIdempotencyKey', this);
  }
}
