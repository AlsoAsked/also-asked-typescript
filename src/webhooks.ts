import type { WebhookEvent } from './models.ts';
import { rejectNotImplemented } from './stub.ts';

/**
 * A web request, as `verifyWebhook` reads it: the platform's `Request` (Node.js, Bun, Deno, Cloudflare Workers,
 * Next.js and Hono's `c.req.raw`) fits it.
 *
 * @remarks
 * Declared structurally, not as the global `Request`, so it doesn't depend on which runtime's types are loaded.
 * A `null` body is an empty body.
 *
 * @public
 */
export interface WebhookRequest {
  /** The request headers; `get` looks a name up case-insensitively. */
  readonly headers: {
    /**
     * Returns a header's value, or `null` when it is absent.
     *
     * @param name - The header name.
     */
    get(name: string): string | null;
  };
  /** The request body, read in `Uint8Array` chunks, or `null` for an empty body. */
  readonly body: {
    /** Locks the body and returns a reader for it. */
    getReader(): {
      /** Reads the next chunk. */
      read(): Promise<{
        /** Whether the body has ended. */
        readonly done: boolean;
        /** The chunk, when `done` is false. */
        readonly value?: Uint8Array | undefined;
      }>;
      /**
       * Stops reading; the SDK calls it once the body passes `maxBodyBytes`.
       *
       * @param reason - Why reading stopped.
       */
      cancel(reason?: unknown): Promise<void>;
    };
  } | null;
}

/**
 * Verifies a webhook delivery from its raw body and headers, then parses it.
 *
 * @remarks
 * Pass the body's bytes exactly as received (for Express, `express.raw({ type: 'application/json' })`); a
 * parsed and re-serialised body fails with `signature_mismatch`. Header names are matched case-insensitively.
 * The raw-bytes form has no body cap: the caller already holds the body.
 *
 * @param rawBody - The body's bytes exactly as received.
 * @param headers - The request headers, as a plain object (Node's `IncomingHttpHeaders`) or a `Headers`-like
 * object.
 * @param signingKey - The webhook signing key, usually from `ALSOASKED_WEBHOOK_SIGNING_KEY`.
 * @returns The verified event.
 * @throws {@link WebhookVerificationError} for a missing or malformed header, a wrong signature or a stale
 * timestamp; answer 401.
 * @throws {@link WebhookMalformedBodyError} for an authentic body that can't be used; answer 2xx and log it.
 * @throws {@link ConfigurationError} for a blank signing key, or one with leading or trailing whitespace.
 *
 * @public
 */
export function verifyWebhook(
  rawBody: Uint8Array,
  headers:
    | Readonly<Record<string, string | readonly string[] | undefined>>
    | {
        /**
         * Returns a header's value, or `null` when it is absent.
         *
         * @param name - The header name.
         */
        get(name: string): string | null;
      },
  signingKey: string,
): Promise<WebhookEvent>;
/**
 * Verifies a webhook delivery from a web request, reading its body under a cap, then parses it.
 *
 * @remarks
 * A `Content-Length` above the cap is refused before reading; otherwise the body is counted while it is read,
 * and reading stops past the cap, so a chunked body is never buffered whole.
 *
 * @param request - The platform's `Request`, or anything that fits {@link WebhookRequest}.
 * @param signingKey - The webhook signing key, usually from `ALSOASKED_WEBHOOK_SIGNING_KEY`.
 * @param options - `maxBodyBytes`, the body cap in bytes (default 1,073,741,824, 1 GiB).
 * @returns The verified event.
 * @throws {@link WebhookBodyTooLargeError} when the body passes the cap; answer 413 and log it.
 * @throws {@link WebhookVerificationError} for a missing or malformed header, a wrong signature or a stale
 * timestamp; answer 401.
 * @throws {@link WebhookMalformedBodyError} for an authentic body that can't be used; answer 2xx and log it.
 *
 * @public
 */
export function verifyWebhook(
  request: WebhookRequest,
  signingKey: string,
  options?: {
    /** The body cap in bytes; default 1,073,741,824 (1 GiB). */
    readonly maxBodyBytes?: number | undefined;
  },
): Promise<WebhookEvent>;
export async function verifyWebhook(...args: readonly unknown[]): Promise<WebhookEvent> {
  return await rejectNotImplemented('verifyWebhook', ...args);
}
