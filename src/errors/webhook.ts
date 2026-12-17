import type { WebhookVerificationReason } from '../enums.ts';
import { AlsoAskedError } from './base.ts';
import { brand } from './brand.ts';

/**
 * A webhook delivery failed verification; answer it with a 401.
 *
 * @public
 */
export class WebhookVerificationError extends AlsoAskedError {
  /** Why verification failed, one of {@link (WebhookVerificationReason:variable)}'s values. */
  declare readonly reason: WebhookVerificationReason;

  static {
    brand(WebhookVerificationError, 'WebhookVerificationError');
  }
}

/**
 * An authentic webhook body that is empty, not a JSON object, undecodable, or came through API v1; answer it with a
 * 2xx and log it.
 *
 * @public
 */
export class WebhookMalformedBodyError extends AlsoAskedError {
  static {
    brand(WebhookMalformedBodyError, 'WebhookMalformedBodyError');
  }
}

/**
 * The webhook request form read more than its body cap; answer it with a 413 and log it.
 *
 * @public
 */
export class WebhookBodyTooLargeError extends AlsoAskedError {
  /** The cap that was exceeded, in bytes. */
  declare readonly maxBodyBytes: number;

  static {
    brand(WebhookBodyTooLargeError, 'WebhookBodyTooLargeError');
  }
}
