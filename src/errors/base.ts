import type { RateLimit } from '../models.ts';
import { baseBrand, brand, brandInstance, hasBrand } from './brand.ts';

/**
 * The base of every error the SDK raises.
 *
 * @remarks
 * Each error class carries its own `Symbol.for("alsoasked.<ClassName>")` brand, and `instanceof` checks the
 * brand, so it holds when an app loads both the ESM and the CommonJS copy of the package. Use
 * {@link isAlsoAskedError} to check for the base class without `instanceof`.
 *
 * @public
 */
export class AlsoAskedError extends Error {
  /**
   * Whether sending this exact call again is safe. It is always false on an error `performSearch` raises once
   * the search exists (the error has `searchId`): the search was created and charged, so call
   * `waitForSearch(error.searchId)` and don't perform it again.
   */
  declare readonly retryable: boolean;
  /** The last `X-Request-Id` that had a value, when a response had one. */
  declare readonly requestId?: string;
  /** The last `CF-Ray` header or Cloudflare JSON `ray_id`, when a response had one. */
  declare readonly rayId?: string;
  /** The account's credits from the last response's `X-AlsoAsked-Credits` header, when it had one. */
  declare readonly credits?: number;
  /** The rate limit from the last response's `X-RateLimit-*` headers, when it had all three. */
  declare readonly rateLimit?: RateLimit;
  /** The last response's `Retry-After`, in milliseconds, when it had one. */
  declare readonly retryAfter?: number;
  /** The search ID, when the call was waiting on a known search. */
  declare readonly searchId?: string;

  /**
   * Creates an error. The SDK creates its errors itself.
   *
   * @internal
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    brandInstance(this, new.target);
  }

  static {
    brand(AlsoAskedError, 'AlsoAskedError');
  }
}

/**
 * Returns whether a value is an error the SDK raised, from either copy of the package.
 *
 * @param value - Any value, usually a caught error.
 * @returns Whether the value carries the `AlsoAskedError` brand.
 *
 * @example
 * ```ts
 * try {
 *   await client.getAccount();
 * } catch (error) {
 *   if (isAlsoAskedError(error) && error.retryable) {
 *     // Try again later.
 *   }
 * }
 * ```
 *
 * @public
 */
export function isAlsoAskedError(value: unknown): value is AlsoAskedError {
  return hasBrand(value, baseBrand);
}

/**
 * A bad API key, an unknown key prefix, an environment that doesn't match the key, an unusable base URL or option,
 * an unusable webhook signing key, or a call on a closed client. Nothing was sent.
 *
 * @public
 */
export class ConfigurationError extends AlsoAskedError {
  static {
    brand(ConfigurationError, 'ConfigurationError');
  }
}

/**
 * A call argument failed a local check. Nothing was sent.
 *
 * @public
 */
export class InvalidArgumentError extends AlsoAskedError {
  /** The parameter that failed, in this SDK's spelling (for example `terms` or `coordinates`). */
  declare readonly argument: string;

  static {
    brand(InvalidArgumentError, 'InvalidArgumentError');
  }
}
