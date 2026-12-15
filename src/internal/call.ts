import type { ResponseMeta, Search } from '../models.ts';
import type { SearchInputs } from '../options.ts';
import type { RequestIdentity } from './messages.ts';
import type { Bound } from './policy.ts';
import type { Reply } from './reply.ts';
import type { Sent } from './transport.ts';

/** A successful response, its metadata and the exchange that got it. */
export interface Outcome {
  readonly reply: Reply;
  readonly meta: ResponseMeta;
  readonly exchange: Exchange;
}

/**
 * The state one search call keeps across its POST and its wait. Its methods are the only way to change it, so
 * each flag has one writer.
 */
export class SearchState {
  /** The key the POST sent; `null` for a wait on a search the caller already has. */
  readonly idempotencyKey: string | null;
  readonly searchInputs: SearchInputs;
  readonly firstSentAt: number;
  /** Whether the first POST asks for `async: true`: a start, or a search of several terms. */
  readonly asyncFirst: boolean;
  #searchId: string | null;
  #ambiguous = false;
  #replayed = false;
  #lastSearch: Search | null = null;
  #lastMeta: ResponseMeta | null = null;
  #lastIdentity: RequestIdentity | null = null;
  #lastRetryAfter: number | null = null;

  private constructor(
    idempotencyKey: string | null,
    searchInputs: SearchInputs,
    firstSentAt: number,
    asyncFirst: boolean,
    searchId: string | null,
  ) {
    this.idempotencyKey = idempotencyKey;
    this.searchInputs = searchInputs;
    this.firstSentAt = firstSentAt;
    this.asyncFirst = asyncFirst;
    this.#searchId = searchId;
  }

  /** The state of a call that POSTs a search. */
  static start(
    idempotencyKey: string,
    searchInputs: SearchInputs,
    firstSentAt: number,
    asyncFirst: boolean,
  ): SearchState {
    return new SearchState(idempotencyKey, searchInputs, firstSentAt, asyncFirst, null);
  }

  /** The state of a call that only waits for a search that exists. */
  static resume(searchId: string, firstSentAt: number): SearchState {
    return new SearchState(null, { terms: [], options: {} }, firstSentAt, false, searchId);
  }

  get searchId(): string | null {
    return this.#searchId;
  }

  /** Whether the POST's outcome is unknown: the server may have the search. */
  get ambiguous(): boolean {
    return this.#ambiguous;
  }

  /** Whether the server replayed the POST: the search existed already. */
  get replayed(): boolean {
    return this.#replayed;
  }

  get lastSearch(): Search | null {
    return this.#lastSearch;
  }

  get lastMeta(): ResponseMeta | null {
    return this.#lastMeta;
  }

  get lastIdentity(): RequestIdentity | null {
    return this.#lastIdentity;
  }

  get lastRetryAfter(): number | null {
    return this.#lastRetryAfter;
  }

  markAmbiguous(): void {
    this.#ambiguous = true;
  }

  /** Records who the request was, for an error raised later. */
  remember(identity: RequestIdentity): void {
    this.#lastIdentity = identity;
  }

  /** Records the metadata and identity of the last response, for an error raised later. */
  rememberResponse(meta: ResponseMeta, identity: RequestIdentity): void {
    this.#lastMeta = meta;
    this.#lastIdentity = identity;
  }

  /** Records the search a POST created or replayed. */
  started(search: Search, meta: ResponseMeta, retryAfter: number | null): void {
    this.#searchId = search.id;
    this.#lastSearch = search;
    this.#lastMeta = meta;
    this.#lastRetryAfter = retryAfter;
    this.#replayed = meta.replayed;
  }

  /** Records the search a poll read. */
  polled(search: Search, meta: ResponseMeta, retryAfter: number | null): void {
    this.#lastSearch = search;
    this.#lastMeta = meta;
    this.#lastRetryAfter = retryAfter;
  }
}

/** What only a search's POST or poll needs on top of a plain request. */
export class SearchCall {
  readonly state: SearchState;
  /** Whether this is a poll of a running search. */
  readonly poll: boolean;
  /** The budget for 409 responses to a `startSearch` POST. */
  readonly conflictBound: Bound | null;
  readonly #asyncDecider: ((timeToHeaders: number) => boolean) | null;

  private constructor(
    state: SearchState,
    poll: boolean,
    conflictBound: Bound | null,
    asyncDecider: ((timeToHeaders: number) => boolean) | null,
  ) {
    this.state = state;
    this.poll = poll;
    this.conflictBound = conflictBound;
    this.#asyncDecider = asyncDecider;
  }

  /**
   * The POST of a search.
   *
   * @param state - The call's state.
   * @param asyncDecider - Decides from an attempt's time to headers whether the POST asks for `async: true`.
   * @param conflictBound - The 409 budget of a `startSearch`, or null.
   */
  static post(
    state: SearchState,
    asyncDecider: (timeToHeaders: number) => boolean,
    conflictBound: Bound | null,
  ): SearchCall {
    return new SearchCall(state, false, conflictBound, asyncDecider);
  }

  /** A poll of a running search. */
  static pollOf(state: SearchState): SearchCall {
    return new SearchCall(state, true, null, null);
  }

  /** Whether an attempt's POST asks for `async: true`. */
  wantsAsync(timeToHeaders: number): boolean {
    return (
      this.state.asyncFirst ||
      this.state.ambiguous ||
      (this.#asyncDecider?.(timeToHeaders) ?? false)
    );
  }
}

/**
 * What a caller asks the transport to send: fixed before the first attempt. The search call's state is the one
 * part the exchange updates.
 */
export interface RequestSpec {
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** The path after the base URL, without the query. */
  readonly path: string;
  /** The query string, with its leading `?`, or an empty string. */
  readonly query: string;
  /** The JSON body, for a POST. */
  readonly body: Readonly<Record<string, unknown>> | null;
  readonly idempotencyKey: string | null;
  /** The time to headers of each attempt, in milliseconds. */
  readonly requestTimeout: number;
  /** Whether `requestTimeout` is the default, which the SDK may shorten for an asynchronous POST. */
  readonly timeoutIsDefault: boolean;
  readonly maxRetries: number;
  readonly maxRetryWait: number;
  readonly signal: AbortSignal | undefined;
  /** The wait-timeout bound of a `performSearch`, `waitForSearch` or poll. */
  readonly waitBound: Bound | null;
  /**
   * Whether the first attempt ignores the wait bound: the first GET of `waitForSearch`, whose time to headers and
   * body read `waitTimeout` doesn't cap. Its later attempts and sleeps are capped as usual.
   */
  readonly firstAttemptUnbounded: boolean;
  /** The search POST or poll this request is, or null for any other request. */
  readonly search: SearchCall | null;
  /** The search a DELETE removes, which a retried DELETE confirms with one GET. */
  readonly deleteSearchId: string | null;
}

/** The fields of a spec a caller sets; the rest take their defaults. */
export type RequestInput = Pick<RequestSpec, 'method' | 'path'> &
  Partial<Omit<RequestSpec, 'method' | 'path'>>;

/**
 * Builds a request spec from the client's configured limits and what the call sets.
 *
 * @param defaults - The limits every request starts with.
 * @param input - The call's own fields.
 * @returns The spec.
 */
export function requestSpec(
  defaults: Pick<
    RequestSpec,
    'requestTimeout' | 'timeoutIsDefault' | 'maxRetries' | 'maxRetryWait'
  >,
  input: RequestInput,
): RequestSpec {
  return {
    query: '',
    body: null,
    idempotencyKey: null,
    signal: undefined,
    waitBound: null,
    firstAttemptUnbounded: false,
    search: null,
    deleteSearchId: null,
    ...defaults,
    ...input,
  };
}

/** The unresolved search POST of an exchange: its state and the key it sent. */
export interface PendingPost {
  readonly state: SearchState;
  readonly key: string;
}

/** One logical request's retry state, owned by the retry loop that sends the spec. */
export class Exchange {
  readonly spec: RequestSpec;
  readonly requestIds: string[] = [];
  readonly rayIds: string[] = [];
  attemptNumber = 0;
  retryNumber = 0;
  /** The 429s in a row this request has had, which sets a poll's backoff because its 429s spend no retry. */
  rateLimitRun = 0;
  conflictAttempt = 0;
  /** Whether any earlier attempt ended with an unknown outcome: no response, a 5xx or a 409. */
  sawUncertainFailure = false;
  lastAttemptAt: number | null = null;
  lastResponseAt: number | null = null;
  /** The request's last response, whole or not: an error without a response of its own takes its metadata. */
  lastReply: Reply | null = null;
  /** What the last attempt produced, the cause of an error a bound or the outcome rule raises after it. */
  lastSent: Sent | null = null;

  constructor(spec: RequestSpec) {
    this.spec = spec;
  }

  /**
   * The wait bound of the attempt about to be sent, or being sent: none for the first attempt of a request whose
   * first attempt `waitTimeout` doesn't cap.
   */
  get attemptWaitBound(): Bound | null {
    return this.spec.firstAttemptUnbounded && this.attemptNumber <= 1 ? null : this.spec.waitBound;
  }

  /** Whether the request is a POST, whose outcome can be unknown. */
  get isPost(): boolean {
    return this.spec.method === 'POST';
  }

  /** Whether this is a poll of a running search. */
  get isPoll(): boolean {
    return this.spec.search?.poll === true;
  }

  /** The search state, when this request is a search's POST or poll. */
  get searchState(): SearchState | null {
    return this.spec.search?.state ?? null;
  }

  /** The search ID this request is about, when known. */
  get searchId(): string | null {
    return this.searchState?.searchId ?? null;
  }

  /**
   * The ID of the search a `performSearch` is polling, or null for any other request. Every error of such a poll is
   * not retryable and says the search exists.
   */
  get performedSearchId(): string | null {
    return this.isPoll && (this.searchState?.idempotencyKey ?? null) !== null
      ? this.searchId
      : null;
  }

  /** The search POST whose outcome is unknown, so a failure of this request must say so. */
  get ambiguousPost(): PendingPost | null {
    const state = this.searchState;
    const key = this.spec.idempotencyKey;
    return this.isPost && state?.ambiguous === true && key !== null ? { state, key } : null;
  }

  /**
   * Whether the request's last response was the typed `idempotency_key_in_progress` 409, which gives
   * `SearchOutcomeUnknownError` its 409 message even if a later attempt got no response.
   */
  get lastResponseIsConflict(): boolean {
    const reply = this.lastReply;
    return reply?.status === 409 && reply.typed.type === 'idempotency_key_in_progress';
  }

  /** Returns the facts that identify this request in an error message. */
  identity(): RequestIdentity {
    return {
      requestIds: [...this.requestIds],
      rayIds: [...this.rayIds],
      method: this.spec.method,
      path: this.spec.path,
      lastResponseAt: this.lastResponseAt,
      lastAttemptAt: this.lastAttemptAt,
    };
  }

  /** Records a response: its request and Ray IDs, and the response itself as the request's last. */
  record(reply: Reply): void {
    this.lastReply = reply;
    this.rateLimitRun = reply.status === 429 ? this.rateLimitRun + 1 : 0;
    const requestId = reply.identifier('X-Request-Id');
    const rayId = reply.observedRayId();
    if (requestId !== null) {
      this.requestIds.push(requestId);
    }
    if (rayId !== null) {
      this.rayIds.push(rayId);
    }
  }

  /**
   * Spends one retry.
   *
   * @returns False, with nothing spent, when `maxRetries` retries have been used already.
   */
  useRetry(): boolean {
    if (this.retryNumber >= this.spec.maxRetries) {
      return false;
    }
    this.retryNumber += 1;
    return true;
  }

  /** Marks a POST as having an unknown outcome: the server may have the search. */
  markAmbiguous(): void {
    if (this.isPost) {
      this.searchState?.markAmbiguous();
    }
  }
}
