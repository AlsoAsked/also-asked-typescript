import { AlsoAskedError } from './base.ts';
import { brand } from './brand.ts';

/**
 * A 3xx, or a complete 2xx body that isn't JSON or doesn't decode.
 *
 * @public
 */
export class UnexpectedResponseError extends AlsoAskedError {
  /** The HTTP status of the last response. */
  declare readonly statusCode: number;
  /** Every `X-Request-Id` seen, in order. */
  declare readonly requestIds: readonly string[];
  /** Every Ray ID seen, in order. */
  declare readonly rayIds: readonly string[];
  /** The number of attempts sent. */
  declare readonly attempts: number;
  /** The idempotency key the call sent, on errors from `performSearch`, `startSearch` and `waitForSearch`. */
  declare readonly idempotencyKey?: string;
  /** The response's `Content-Type`. */
  declare readonly contentType?: string;
  /** The first 500 code points of the body. */
  declare readonly bodyExcerpt?: string;
  /** The `Location` header of a 3xx. */
  declare readonly location?: string;

  static {
    brand(UnexpectedResponseError, 'UnexpectedResponseError');
  }
}

/**
 * No response after the retries (connect, reset, TLS), or a 2xx body cut off mid-transfer.
 *
 * @public
 */
export class APIConnectionError extends AlsoAskedError {
  /** Every `X-Request-Id` seen, in order. */
  declare readonly requestIds: readonly string[];
  /** Every Ray ID seen, in order. */
  declare readonly rayIds: readonly string[];
  /** The number of attempts sent. */
  declare readonly attempts: number;
  /** The idempotency key the call sent, on errors from `performSearch`, `startSearch` and `waitForSearch`. */
  declare readonly idempotencyKey?: string;

  static {
    brand(APIConnectionError, 'APIConnectionError', { retryable: true });
  }
}

/**
 * `requestTimeout` or the body inactivity limit expired with no response, or a `waitTimeout` ended a call that had
 * none. A caller's own `signal` rejects with the signal's reason instead.
 *
 * @public
 */
export class APITimeoutError extends APIConnectionError {
  static {
    brand(APITimeoutError, 'APITimeoutError', { retryable: true });
  }
}
