import type { ResponseMeta, Search } from '../models.ts';
import type { SearchInputs } from '../options.ts';
import type { RequestIdentity } from './messages.ts';
import type { Bound } from './policy.ts';
import type { Reply } from './reply.ts';

/** The state one search call keeps across its POST and its wait. */
export class SearchState {
  readonly idempotencyKey: string;
  readonly searchInputs: SearchInputs;
  readonly firstSentAt: number;
  searchId: string | null = null;
  ambiguous = false;
  conflictSeen = false;
  conflictBudgetExhausted = false;
  replayed = false;
  lastSearch: Search | null = null;
  lastMeta: ResponseMeta | null = null;
  lastIdentity: RequestIdentity | null = null;
  asyncFirst = false;
  asyncRetry = false;

  constructor(idempotencyKey: string, searchInputs: SearchInputs, firstSentAt: number) {
    this.idempotencyKey = idempotencyKey;
    this.searchInputs = searchInputs;
    this.firstSentAt = firstSentAt;
  }
}

/** What a caller asks the transport to send: fixed before the first attempt and never changed by it. */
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
  /** The search a POST creates or a poll reads, kept across the call's POST and its polls. */
  readonly searchState: SearchState | null;
  /** The search ID a poll reads. */
  readonly searchId: string | null;
  /** The search a DELETE removes, which a retried DELETE confirms with one GET. */
  readonly deleteSearchId: string | null;
  /** Whether this is a poll of a running search. */
  readonly poll: boolean;
  /** Decides, from an attempt's effective time to headers, whether a POST asks for `async: true`. */
  readonly asyncDecider: ((effectiveTimeout: number) => boolean) | null;
  /** The budget for 409 responses to a `startSearch` POST. */
  readonly conflictBound: Bound | null;
  /** The wait-timeout bound of a `performSearch`, `waitForSearch` or poll. */
  readonly waitBound: Bound | null;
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
    searchState: null,
    searchId: null,
    deleteSearchId: null,
    poll: false,
    asyncDecider: null,
    conflictBound: null,
    waitBound: null,
    ...defaults,
    ...input,
  };
}

/** One logical request's retry state, owned by the retry loop that sends the spec. */
export class Exchange {
  readonly spec: RequestSpec;
  readonly requestIds: string[] = [];
  readonly rayIds: string[] = [];
  attemptNumber = 0;
  retryNumber = 0;
  conflictAttempt = 0;
  lastFailureRetryable = false;
  ambiguous = false;
  lastAttemptAt: number | null = null;
  lastResponseAt: number | null = null;

  constructor(spec: RequestSpec) {
    this.spec = spec;
  }

  /** Whether the request is a POST, whose outcome can be unknown. */
  get isPost(): boolean {
    return this.spec.method === 'POST';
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

  /** Records a response's request and Ray IDs. */
  record(reply: Reply): void {
    const requestId = reply.header('X-Request-Id');
    const rayId = reply.header('CF-Ray');
    if (requestId !== null && requestId !== '') {
      this.requestIds.push(requestId);
    }
    if (rayId !== null && rayId !== '') {
      this.rayIds.push(rayId);
    }
  }

  /** Marks a POST and its search state as ambiguous: the server may have the search. */
  markAmbiguous(): void {
    if (this.isPost) {
      this.ambiguous = true;
      if (this.spec.searchState !== null) {
        this.spec.searchState.ambiguous = true;
      }
    }
  }

  /** Switches a retried POST to `async: true` once the outcome is unknown. */
  markAsync(): void {
    if (this.spec.searchState !== null && this.ambiguous) {
      this.spec.searchState.asyncRetry = true;
    }
  }
}
