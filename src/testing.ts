/**
 * Test helpers: sign a webhook body as AlsoAsked does, to test your own handler.
 *
 * @packageDocumentation
 */
import { notImplemented, rejectNotImplemented } from './stub.ts';

/**
 * Signs a webhook body as AlsoAsked does and returns the headers a delivery carries.
 *
 * @param rawBody - The body's bytes; {@link sampleWebhookBody} gives a v1.1 body.
 * @param signingKey - The webhook signing key your handler verifies with.
 * @param timestamp - The delivery time; default now. Use a time more than 300 seconds away for a stale event.
 * @returns The `X-AlsoAsked-Timestamp` and `X-AlsoAsked-Signature` headers.
 *
 * @public
 */
export async function signWebhookForTesting(
  rawBody: Uint8Array,
  signingKey: string,
  timestamp?: Date,
): Promise<Readonly<Record<string, string>>> {
  return await rejectNotImplemented('signWebhookForTesting', rawBody, signingKey, timestamp);
}

/**
 * Returns a sample v1.1 webhook body, a completed sandbox search, as fresh bytes on every call.
 *
 * @returns The body's bytes.
 *
 * @public
 */
export function sampleWebhookBody(): Uint8Array {
  throw notImplemented('sampleWebhookBody');
}
