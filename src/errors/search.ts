import type { Search } from '../models.ts';
import type { SearchOptions } from '../options.ts';
import { AlsoAskedError } from './base.ts';
import { brand } from './brand.ts';

/**
 * `performSearch` or `startSearch` ended without a 2xx after an attempt whose outcome is unknown.
 *
 * @remarks
 * The search may have been created and charged. To get it without paying twice, call `performSearch` again
 * with the same terms in the same order, the same options and `idempotencyKey: error.idempotencyKey` before
 * `retryBefore`.
 *
 * @public
 */
export class SearchOutcomeUnknownError extends AlsoAskedError {
  /** The idempotency key the call sent; pass it again to get the search without paying twice. */
  declare readonly idempotencyKey: string;
  /** The terms and options as sent, never headers. */
  declare readonly searchInputs: {
    /** The terms as sent. */
    readonly terms: readonly string[];
    /** The search inputs as sent. */
    readonly options: SearchOptions;
  };
  /** When the first attempt was sent. */
  declare readonly firstSentAt: Date;
  /** `firstSentAt` plus 24 hours; resend with the key before then. */
  declare readonly retryBefore: Date;
  /** The number of attempts sent. */
  declare readonly attempts: number;
  /** Every `X-Request-Id` seen, in order. */
  declare readonly requestIds: readonly string[];
  /** Every Ray ID seen, in order. */
  declare readonly rayIds: readonly string[];

  static {
    brand(SearchOutcomeUnknownError, 'SearchOutcomeUnknownError', false);
  }
}

/**
 * `waitTimeout` or the `signal` ended the wait while the search was still running.
 *
 * @remarks
 * The search is still running: call `waitForSearch(error.searchId)` and don't perform it again.
 *
 * @public
 */
export class SearchWaitTimeoutError extends AlsoAskedError {
  /** The last search seen. */
  declare readonly lastSearch?: Search;
  /** The idempotency key the search was created with, when the call sent one. */
  declare readonly idempotencyKey?: string;

  static {
    brand(SearchWaitTimeoutError, 'SearchWaitTimeoutError', false);
  }
}

/**
 * The wait helper saw `deleted: true`.
 *
 * @public
 */
export class SearchDeletedError extends AlsoAskedError {
  /** The idempotency key the search was created with, when the call sent one. */
  declare readonly idempotencyKey?: string;

  static {
    brand(SearchDeletedError, 'SearchDeletedError', false);
  }
}
