import { WebhookVerificationReason } from './enums.ts';
import {
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from './errors/webhook.ts';
import { invalidArgument, rejectUnknownOptions } from './internal/arguments.ts';
import { concatBytes } from './internal/bytes.ts';
import { WEBHOOK_MAX_BODY_BYTES, WEBHOOK_TOLERANCE_SECONDS } from './internal/defaults.ts';
import { makeError } from './internal/make-error.ts';
import {
  SIGNATURE_HEADER,
  signatureMatches,
  TIMESTAMP_HEADER,
  validateSigningKey,
} from './internal/signing.ts';
import { decodeWebhook } from './internal/webhook-decode.ts';
import type { WebhookEvent } from './models.ts';

const TIMESTAMP_PATTERN = /^[0-9]{1,12}$/u;
const DIGITS_ONLY = /^[0-9]+$/u;
/** A webhook signature, and the shape of a webhook signing key: 96 hexadecimal characters. */
const HEX_96 = /^[0-9a-fA-F]{96}$/u;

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

interface HeaderGetter {
  get(name: string): string | null;
}

type HeaderBag = Readonly<Record<string, string | readonly string[] | undefined>> | HeaderGetter;

function isHeaderBag(value: unknown): value is HeaderBag {
  return typeof value === 'object' && value !== null;
}

function isHeaderGetter(headers: HeaderBag): headers is HeaderGetter {
  return typeof (headers as { get?: unknown }).get === 'function';
}

function trimSpaceAndTab(value: string): string {
  return value.replace(/^[ \t]+|[ \t]+$/gu, '');
}

/**
 * The first element of a header value, trimmed of spaces and tabs; neither webhook header can contain a comma, and
 * servers join repeats. A value that is empty after trimming counts as missing.
 */
function firstElement(value: string): string | null {
  const first = trimSpaceAndTab(value.split(',')[0] ?? '');
  return first === '' ? null : first;
}

function headerValue(headers: HeaderBag, name: string): string | null {
  if (isHeaderGetter(headers)) {
    const value = headers.get(name);
    // A `Map` or another getter may answer `undefined`; any non-string counts as absent.
    return typeof value === 'string' ? firstElement(value) : null;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower) {
      continue;
    }
    const first = typeof value === 'string' ? value : value?.[0];
    return typeof first === 'string' ? firstElement(first) : null;
  }
  return null;
}

function verificationError(
  reason: WebhookVerificationReason,
  message: string,
): WebhookVerificationError {
  return makeError(WebhookVerificationError, message, { reason });
}

interface CheckedHeaders {
  readonly timestamp: string;
  readonly signature: string;
}

/** Checks the headers, timestamp format, signature format and tolerance before any body is read. */
function checkHeaders(headers: unknown, now: () => number): CheckedHeaders {
  if (!isHeaderBag(headers)) {
    throw invalidArgument(
      'headers',
      'headers must be the request headers: a plain object, such as request.headers in Express, or a Headers object.',
    );
  }
  const timestamp = headerValue(headers, TIMESTAMP_HEADER);
  const signature = headerValue(headers, SIGNATURE_HEADER);
  if (timestamp === null || signature === null) {
    throw verificationError(
      WebhookVerificationReason.MISSING_HEADER,
      'The webhook signature or timestamp header is missing.',
    );
  }
  if (!TIMESTAMP_PATTERN.test(timestamp)) {
    throw verificationError(
      WebhookVerificationReason.INVALID_TIMESTAMP,
      "The webhook timestamp header isn't 1 to 12 ASCII digits.",
    );
  }
  if (!HEX_96.test(signature)) {
    throw verificationError(
      WebhookVerificationReason.INVALID_SIGNATURE_FORMAT,
      "The webhook signature header isn't 96 hexadecimal characters.",
    );
  }
  if (Math.abs(now() - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) {
    throw verificationError(
      WebhookVerificationReason.TIMESTAMP_OUTSIDE_TOLERANCE,
      `The webhook is authentic but its timestamp is more than ${String(WEBHOOK_TOLERANCE_SECONDS)} seconds old or ahead.`,
    );
  }
  return { timestamp, signature };
}

/** Checks the signature over the body, then parses it. */
async function verifyCheckedBytes(
  rawBody: Uint8Array,
  signingKey: string,
  checked: CheckedHeaders,
): Promise<WebhookEvent> {
  if (!(await signatureMatches(rawBody, signingKey, checked.timestamp, checked.signature))) {
    throw verificationError(
      WebhookVerificationReason.SIGNATURE_MISMATCH,
      HEX_96.test(signingKey)
        ? "The webhook signature doesn't match the body. The usual cause is a body that was parsed and serialised again: verify the raw request body."
        : "The webhook signature doesn't match the body, and the signing key doesn't look like a webhook signing key (96 hex characters); this looks like an API key.",
    );
  }
  try {
    return decodeWebhook(rawBody);
  } catch (error) {
    const detail = error instanceof Error && error.message !== '' ? ` ${error.message}` : '';
    throw makeError(
      WebhookMalformedBodyError,
      `The webhook body is authentic but empty, not a JSON object or can't be decoded.${detail}`,
      {},
      error,
    );
  }
}

async function verifyBytes(
  rawBody: Uint8Array,
  headers: unknown,
  signingKey: unknown,
  now: () => number,
): Promise<WebhookEvent> {
  validateSigningKey(signingKey);
  const checked = checkHeaders(headers, now);
  return await verifyCheckedBytes(rawBody, signingKey, checked);
}

function isBytes(value: unknown): value is Uint8Array {
  // `instanceof` would refuse bytes made in another realm (a `vm` context, a test sandbox).
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]'
  );
}

function isArrayBuffer(value: unknown): boolean {
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
}

function isRequest(value: unknown): value is WebhookRequest {
  if (typeof value !== 'object' || value === null || !('headers' in value) || !('body' in value)) {
    return false;
  }
  const { headers, body } = value;
  return (
    typeof headers === 'object' &&
    headers !== null &&
    'get' in headers &&
    typeof headers.get === 'function' &&
    (body === null ||
      (typeof body === 'object' && 'getReader' in body && typeof body.getReader === 'function'))
  );
}

function openReader(
  request: WebhookRequest,
): ReturnType<NonNullable<WebhookRequest['body']>['getReader']> | undefined {
  try {
    return request.body?.getReader();
  } catch (error) {
    throw invalidArgument(
      'request',
      'The request body was already read or is locked. Verify the webhook before anything reads or parses the request (request.json(), request.text(), a body parser), because the signature covers its raw bytes.',
      error,
    );
  }
}

async function cancelOverCap(reader: NonNullable<ReturnType<typeof openReader>>): Promise<void> {
  try {
    await reader.cancel('The body is over the cap.');
  } catch {
    // The cap is what the caller must answer; a failing cancel must not replace it.
  }
}

async function readCapped(request: WebhookRequest, maxBodyBytes: number): Promise<Uint8Array> {
  const reader = openReader(request);
  const declared = request.headers.get('Content-Length');
  const tooLarge = (): Error =>
    makeError(
      WebhookBodyTooLargeError,
      `The webhook body is larger than ${String(maxBodyBytes)} bytes.`,
      { maxBodyBytes },
    );
  if (
    declared !== null &&
    DIGITS_ONLY.test(declared.trim()) &&
    Number(declared.trim()) > maxBodyBytes
  ) {
    if (reader !== undefined) {
      await cancelOverCap(reader);
    }
    throw tooLarge();
  }
  if (reader === undefined) {
    return new Uint8Array(0);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  let ended = false;
  while (!ended) {
    const { done, value } = await reader.read();
    if (done || value === undefined) {
      ended = true;
    } else {
      total += value.length;
      if (total > maxBodyBytes) {
        await cancelOverCap(reader);
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  return concatBytes(chunks);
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
 * @throws {@link ConfigurationError} for an empty signing key, or one that starts or ends with a space or a
 * character outside printable ASCII.
 *
 * @example
 * ```ts
 * app.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
 *   try {
 *     const event = await verifyWebhook(req.body, req.headers, process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '');
 *     if (event.environment === client.environment) {
 *       console.log(`Queue ${event.search.id}`); // Queue the search ID, never the raw request.
 *     }
 *     res.sendStatus(204);
 *   } catch (error) {
 *     if (error instanceof WebhookVerificationError) {
 *       res.sendStatus(401);
 *     } else if (error instanceof WebhookMalformedBodyError) {
 *       console.warn(error.message); // Authentic but unusable: answer 2xx and log it.
 *       res.sendStatus(204);
 *     } else {
 *       throw error;
 *     }
 *   }
 * });
 * ```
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
 * The headers, timestamp format, signature format and timestamp tolerance are checked before the body is read;
 * a request that passes them reads its body under the cap. A `Content-Length` above the cap is refused before
 * reading; otherwise the body is counted while it is read, and reading stops past the cap, so a chunked body is
 * never buffered whole.
 *
 * @param request - The platform's `Request`, or anything that fits {@link WebhookRequest}.
 * @param signingKey - The webhook signing key, usually from `ALSOASKED_WEBHOOK_SIGNING_KEY`.
 * @param options - `maxBodyBytes`, the body cap in bytes (default 1,073,741,824, 1 GiB).
 * @returns The verified event.
 * @throws {@link WebhookBodyTooLargeError} when the body passes the cap; answer 413 and log it. A missing or
 * out-of-tolerance header is refused before the body is read.
 * @throws {@link WebhookVerificationError} for a missing or malformed header, a wrong signature or a stale
 * timestamp; answer 401.
 * @throws {@link WebhookMalformedBodyError} for an authentic body that can't be used; answer 2xx and log it.
 *
 * @example
 * ```ts
 * export async function POST(request: Request): Promise<Response> {
 *   try {
 *     const event = await verifyWebhook(request, process.env['ALSOASKED_WEBHOOK_SIGNING_KEY'] ?? '');
 *     console.log(`Queue ${event.search.id}`); // Queue the search ID, never the raw request.
 *     return new Response(null, { status: 204 });
 *   } catch (error) {
 *     if (error instanceof WebhookVerificationError) {
 *       return new Response(null, { status: 401 });
 *     }
 *     throw error;
 *   }
 * }
 * ```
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
export async function verifyWebhook(
  first: Uint8Array | WebhookRequest,
  second: HeaderBag | string,
  third?: string | { readonly maxBodyBytes?: number | undefined },
): Promise<WebhookEvent> {
  return await verifyWebhookAt(() => Date.now() / 1000, first, second, third);
}

/**
 * Runs {@link verifyWebhook} against a clock, so tests can fix the time the tolerance check reads.
 * Internal: only tests import it, and the package entry points don't export it.
 *
 * @param now - The current time in seconds since the epoch.
 * @param first - The raw body, or the web request.
 * @param second - The headers, or the signing key.
 * @param third - The signing key, or the options.
 * @returns The verified event.
 */
export async function verifyWebhookAt(
  now: () => number,
  first: Uint8Array | WebhookRequest,
  second: HeaderBag | string,
  third?: string | { readonly maxBodyBytes?: number | undefined },
): Promise<WebhookEvent> {
  // A JavaScript caller can pass anything for the arguments after the first, so they are checked as unknown.
  const headersOrKey: unknown = second;
  const keyOrOptions: unknown = third;
  if (isBytes(first)) {
    return await verifyBytes(first, headersOrKey, keyOrOptions, now);
  }
  const candidate: unknown = first;
  if (isRequest(candidate)) {
    validateSigningKey(headersOrKey);
    if (typeof keyOrOptions === 'object' && keyOrOptions !== null) {
      rejectUnknownOptions(keyOrOptions, ['maxBodyBytes']);
    }
    const cap = validateMaxBodyBytes(
      typeof keyOrOptions === 'object' && keyOrOptions !== null && 'maxBodyBytes' in keyOrOptions
        ? keyOrOptions.maxBodyBytes
        : undefined,
    );
    const checked = checkHeaders(candidate.headers, now);
    const body = await readCapped(candidate, cap);
    return await verifyCheckedBytes(body, headersOrKey, checked);
  }
  if (isArrayBuffer(candidate)) {
    throw invalidArgument(
      'rawBody',
      'rawBody must be a Uint8Array: wrap an ArrayBuffer with new Uint8Array(buffer). A Node.js Buffer is already one.',
    );
  }
  throw invalidArgument(
    'rawBody',
    'rawBody must be the raw request body as bytes, not a parsed object or a string (Express: express.raw({ type: "application/json" }); Next.js and Workers: pass the request itself).',
  );
}

function validateMaxBodyBytes(maxBodyBytes: unknown): number {
  if (maxBodyBytes === undefined) {
    return WEBHOOK_MAX_BODY_BYTES;
  }
  if (typeof maxBodyBytes !== 'number' || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0) {
    throw invalidArgument(
      'maxBodyBytes',
      'maxBodyBytes must be a non-negative integer number of bytes.',
    );
  }
  return maxBodyBytes;
}
