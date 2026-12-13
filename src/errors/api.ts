import type { FieldError } from '../models.ts';
import { AlsoAskedError } from './base.ts';
import { brand } from './brand.ts';

/**
 * The API answered with an error response.
 *
 * @remarks
 * Specific subclasses are chosen only by the error type, the body's `status` field when it is a string, except
 * that every 429 is a {@link RateLimitError}. Any other response with no type or an unknown type is an `APIError`
 * carrying the HTTP status.
 *
 * @public
 */
export class APIError extends AlsoAskedError {
  /** The body's `status` when it is a string, or `null` for an untyped response. */
  declare readonly type: string | null;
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
  /** The response's `Content-Type`, for an untyped response. */
  declare readonly contentType?: string;
  /** The first 500 code points of an untyped response's body. */
  declare readonly bodyExcerpt?: string;

  static {
    brand(APIError, 'APIError');
  }
}

/**
 * `missing_api_key` or `api_access_disabled` (401), or `invalid_api_key` (403).
 *
 * @public
 */
export class AuthenticationError extends APIError {
  static {
    brand(AuthenticationError, 'AuthenticationError');
  }
}

/**
 * `insufficient_plan` (402): the account's plan doesn't include API access.
 *
 * @public
 */
export class InsufficientPlanError extends APIError {
  static {
    brand(InsufficientPlanError, 'InsufficientPlanError');
  }
}

/**
 * `insufficient_credits` (402): the account has too few credits for the search.
 *
 * @public
 */
export class InsufficientCreditsError extends APIError {
  static {
    brand(InsufficientCreditsError, 'InsufficientCreditsError');
  }
}

/**
 * `invalid_body` (400): the request body wasn't valid JSON.
 *
 * @public
 */
export class BadRequestError extends APIError {
  static {
    brand(BadRequestError, 'BadRequestError');
  }
}

/**
 * `not_found` (404): the search isn't in the search history.
 *
 * @public
 */
export class NotFoundError extends APIError {
  static {
    brand(NotFoundError, 'NotFoundError');
  }
}

/**
 * `unknown_endpoint` (404): no endpoint at the path, for example a base URL without `/v1.1`.
 *
 * @public
 */
export class UnknownEndpointError extends APIError {
  static {
    brand(UnknownEndpointError, 'UnknownEndpointError');
  }
}

/**
 * `method_not_allowed` (405).
 *
 * @public
 */
export class MethodNotAllowedError extends APIError {
  /** The response's `Allow` header. */
  declare readonly allow?: string;

  static {
    brand(MethodNotAllowedError, 'MethodNotAllowedError');
  }
}

/**
 * `validation` (422): the server rejected an input.
 *
 * @public
 */
export class ValidationError extends APIError {
  /** The body's `errors`, with the wire field names unchanged; empty when absent. */
  declare readonly fieldErrors: readonly FieldError[];

  static {
    brand(ValidationError, 'ValidationError');
  }
}

/**
 * `idempotency_key_mismatch` (422): the idempotency key was used for a different search.
 *
 * @public
 */
export class IdempotencyKeyMismatchError extends APIError {
  static {
    // biome-ignore lint/security/noSecrets: a class name, not a secret.
    brand(IdempotencyKeyMismatchError, 'IdempotencyKeyMismatchError');
  }
}

/**
 * Any 429, whatever its body's type (`rate_limit_exceeded`, none, an unknown one or another known one); `type`
 * keeps the body's own.
 *
 * @public
 */
export class RateLimitError extends APIError {
  /** The page to resume from, on a `RateLimitError` from `iterateSearches`. */
  declare readonly page?: number;

  static {
    brand(RateLimitError, 'RateLimitError', { retryable: true });
  }
}

/**
 * `internal_server` (500).
 *
 * @remarks
 * The request that got it created no charged search, or had its incomplete terms set to `error` and refunded.
 *
 * @public
 */
export class ServerError extends APIError {
  static {
    brand(ServerError, 'ServerError', { retryable: true });
  }
}
