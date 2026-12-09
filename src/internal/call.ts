import type { ResponseMeta, Search } from '../models.ts';
import type { SearchInputs } from '../options.ts';
import { MAX_RETRIES, MAX_RETRY_WAIT, REQUEST_TIMEOUT_OTHER } from './defaults.ts';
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

/** One logical request's state: made per call, so a shared client stays safe by construction. */
export class Call {
  readonly method: string;
  readonly path: string;
  isPost = false;
  poll = false;
  body: Readonly<Record<string, unknown>> | null = null;
  idempotencyKey: string | null = null;
  requestTimeout: number = REQUEST_TIMEOUT_OTHER;
  timeoutIsDefault = true;
  maxRetries: number = MAX_RETRIES;
  maxRetryWait: number = MAX_RETRY_WAIT;
  searchState: SearchState | null = null;
  searchId: string | null = null;
  asyncDecider: ((effectiveTimeout: number) => boolean) | null = null;
  conflictBound: Bound | null = null;
  waitBound: Bound | null = null;
  signal: AbortSignal | undefined = undefined;
  deleteSearchId: string | null = null;
  readonly requestIds: string[] = [];
  readonly rayIds: string[] = [];
  attemptNumber = 0;
  retryNumber = 0;
  conflictAttempt = 0;
  lastFailureRetryable = false;
  ambiguous = false;
  lastAttemptAt: number | null = null;
  lastResponseAt: number | null = null;

  constructor(method: string, path: string) {
    this.method = method;
    this.path = path;
  }

  /** Returns the facts that identify this call's request in an error message. */
  identity(): RequestIdentity {
    return {
      requestIds: [...this.requestIds],
      rayIds: [...this.rayIds],
      method: this.method,
      path: this.path,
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

  /** Marks the call and its search state as ambiguous. */
  markAmbiguous(): void {
    if (this.isPost) {
      this.ambiguous = true;
      if (this.searchState !== null) {
        this.searchState.ambiguous = true;
      }
    }
  }

  /** Switches a retried POST to `async: true` once the outcome is unknown. */
  markAsync(): void {
    if (this.searchState !== null && this.ambiguous) {
      this.searchState.asyncRetry = true;
    }
  }
}
