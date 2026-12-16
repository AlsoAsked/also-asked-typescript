import {
  APIError,
  MethodNotAllowedError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from '../errors/api.ts';
import type { SearchOutcomeUnknownError } from '../errors/search.ts';
import {
  APIConnectionError,
  APITimeoutError,
  type UnexpectedResponseError,
} from '../errors/transport.ts';
import type { FieldError, ResponseMeta } from '../models.ts';
import type { Exchange, PendingPost } from './call.ts';
import { decodeFieldErrors } from './decode.ts';
import {
  metaFields,
  outcomeUnknownError,
  TYPED_ERRORS,
  unexpectedResponseError,
  waitTimeoutError,
} from './failures.ts';
import { type ErrorClass, makeError, setFields } from './make-error.ts';
import {
  bodyExcerpt,
  connectionMessage,
  deadlineMessage,
  decodeFailureMessage,
  type RequestIdentity,
  redirectMessage,
  requestSuffix,
  searchKnownSuffix,
} from './messages.ts';
import { isRetryableServerStatus } from './policy.ts';
import { redactIdentity, redactMeta, redactSecret } from './redact.ts';
import { parseRetryAfter, type Reply, responseMeta } from './reply.ts';
import type { FailedSent } from './transport.ts';

/** The typed bodies that prove no search exists under the key, each only on its own status. */
const PROVES_NO_SEARCH: ReadonlyMap<number, ReadonlySet<string>> = new Map([
  [400, new Set(['invalid_body'])],
  [402, new Set(['insufficient_credits'])],
  [422, new Set(['validation', 'idempotency_key_mismatch'])],
]);

/**
 * Returns the response's metadata, with the search's key and whether the server replayed it.
 *
 * @param reply - The response.
 * @param key - The idempotency key the call sent.
 * @returns The metadata.
 */
export function metaOf(reply: Reply, key: string | null): ResponseMeta {
  const meta = responseMeta(
    reply,
    key ?? undefined,
    isReplayed(reply.header('Idempotent-Replayed')),
  );
  const rayId = reply.observedRayId();
  return rayId === null || meta.rayId === rayId ? meta : { ...meta, rayId };
}

/**
 * Whether an `Idempotent-Replayed` value means a replay: `true`, trimmed of spaces and tabs, compared ASCII
 * case-insensitively. Anything else, or no header, is not a replay.
 */
function isReplayed(value: string | null): boolean {
  const trimmed = value?.replace(/^[ \t]+|[ \t]+$/gu, '') ?? '';
  return trimmed.replace(/[A-Z]/gu, (letter) => letter.toLowerCase()) === 'true';
}

function contentTypeOf(reply: Reply): string | null {
  return reply.header('Content-Type');
}

function seconds(milliseconds: number): string {
  return String(Math.ceil(milliseconds / 1000));
}

function untypedMessage(
  reply: Reply,
  body: Readonly<Record<string, unknown>> | null,
  retryAfter: number | null,
  redact: (text: string) => string,
): string {
  const { status } = reply;
  const text = String(status);
  const contentType = contentTypeOf(reply);
  if (body !== null) {
    if (typeof body['status'] === 'number') {
      const rawCode = body['error_code'];
      const code =
        typeof rawCode === 'number' || typeof rawCode === 'string'
          ? redact(String(rawCode))
          : 'unknown';
      const observedRay = reply.observedRayId();
      const ray = observedRay === null ? 'unknown' : redact(observedRay);
      if (status === 429 && retryAfter !== null) {
        return `Cloudflare returned error ${code} (${text}). Ray ID ${ray}. Retry after ${seconds(retryAfter)} seconds.`;
      }
      return `Cloudflare returned error ${code} (${text}). Ray ID ${ray}.`;
    }
    if (typeof body['message'] === 'string') {
      return redact(body['message']);
    }
  }
  if (status === 404 || status === 405) {
    return `The AlsoAsked API didn't send this ${text} response. Check the base URL and the HTTP method.`;
  }
  if (status === 403) {
    const shownContentType = contentType === null ? null : redact(contentType);
    return `The request was blocked before it reached the AlsoAsked API (${text}, ${shownContentType ?? 'no content type'}).`;
  }
  if (contentType === null) {
    return `The AlsoAsked API returned ${text} with an empty body.`;
  }
  return `The AlsoAsked API returned ${text} with a ${redact(contentType)} body.`;
}

function statesWait(
  reply: Reply,
  body: Readonly<Record<string, unknown>> | null,
  retryAfter: number | null,
): boolean {
  return (
    reply.status === 429 &&
    retryAfter !== null &&
    body !== null &&
    typeof body['status'] === 'number'
  );
}

function trailingHint(
  errorClass: ErrorClass<APIError>,
  typedMessage: string | null,
  reply: Reply,
  body: Readonly<Record<string, unknown>> | null,
  retryAfter: number | null,
): string {
  if (
    errorClass !== RateLimitError ||
    (typedMessage === null && statesWait(reply, body, retryAfter))
  ) {
    return '';
  }
  if (retryAfter === null) {
    return ' The response had no Retry-After; wait before retrying.';
  }
  return ` Retry after ${seconds(retryAfter)} seconds.`;
}

interface Classified {
  readonly errorClass: ErrorClass<APIError>;
  readonly retryable: boolean;
  readonly typedMessage: string | null;
}

function classifyResponse(
  reply: Reply,
  bodyType: string | null,
  body: Readonly<Record<string, unknown>> | null,
): Classified {
  let retryable = isRetryableServerStatus(reply.status);
  if (bodyType === null) {
    return reply.status === 429
      ? { errorClass: RateLimitError, retryable: true, typedMessage: null }
      : { errorClass: APIError, retryable, typedMessage: null };
  }
  const raw = body?.['message'];
  const typedMessage = typeof raw === 'string' ? raw : null;
  // Every 429 is a rate limit, whatever its type; the error's `type` keeps the body's own.
  if (reply.status === 429) {
    return { errorClass: RateLimitError, retryable: true, typedMessage };
  }
  const errorClass = TYPED_ERRORS.get(bodyType) ?? APIError;
  if (bodyType === 'rate_limit_exceeded' || bodyType === 'internal_server') {
    retryable = true;
  } else if (errorClass !== APIError) {
    retryable = false;
  }
  return { errorClass, retryable, typedMessage };
}

/**
 * Builds every error a request can end with, from the exchange and the response it ended on: the contract's
 * typed and untyped API errors, the unusable-response and redirect errors, the timeouts and connection
 * failures, and the outcome-unknown wrapper of a search POST. The message text lives in `messages.ts`, the
 * field assembly of the search errors in `failures.ts` and the construction itself in `make-error.ts`.
 */
export class RequestErrors {
  readonly #secret: string;

  constructor(secret = '') {
    this.#secret = secret;
  }

  /** The client's API key, for scrubbing server text in errors built outside this class. */
  get secret(): string {
    return this.#secret;
  }

  #scrub(text: string): string {
    return redactSecret(text, this.#secret);
  }

  #scrubIdentity(identity: RequestIdentity): RequestIdentity {
    return redactIdentity(identity, this.#secret);
  }

  #scrubMeta(meta: ResponseMeta | null): ResponseMeta | null {
    return meta === null ? null : redactMeta(meta, this.#secret);
  }

  #scrubFieldErrors(wire: unknown): readonly FieldError[] {
    return decodeFieldErrors(wire).map(({ field, message }) => ({
      field: field === null ? null : this.#scrub(field),
      message: this.#scrub(message),
    }));
  }

  /** Returns the parsed Retry-After, in milliseconds. */
  retryAfter(reply: Reply): number | null {
    return parseRetryAfter(reply, reply.arrivedAt);
  }

  /**
   * Returns the metadata and Retry-After an error carries: those of the response it ended on, or for an error
   * without one, those of the request's last response, whose Retry-After counts from when it arrived.
   *
   * @param exchange - The request.
   * @param reply - The response the error ended on, or null when none arrived.
   * @param key - The idempotency key the request sent.
   */
  #answer(
    exchange: Exchange,
    reply: Reply | null,
    key: string | null,
  ): { readonly meta: ResponseMeta | null; readonly retryAfter: number | null } {
    if (reply !== null) {
      return { meta: metaOf(reply, key), retryAfter: this.retryAfter(reply) };
    }
    const last = exchange.lastReply;
    return last === null
      ? { meta: null, retryAfter: null }
      : { meta: metaOf(last, key), retryAfter: parseRetryAfter(last, last.arrivedAt) };
  }

  /**
   * Builds the contract's error for a response that isn't a success.
   *
   * @param reply - The response.
   * @param exchange - The request it answered.
   * @returns The error to throw; an outcome-unknown error when an earlier attempt was ambiguous.
   */
  errorFor(reply: Reply, exchange: Exchange): Error {
    const pending = exchange.ambiguousPost;
    const { error, identity } = this.#responseError(reply, exchange);
    const { type: bodyType } = reply.typed;
    if (
      pending !== null &&
      (reply.isRedirect ||
        !(bodyType !== null && PROVES_NO_SEARCH.get(reply.status)?.has(bodyType) === true))
    ) {
      return this.outcomeUnknown(exchange, pending, reply, error, identity);
    }
    return error;
  }

  /**
   * Builds the error a response that isn't a success gives on its own, before the outcome rule of a search POST:
   * the redirect error of a 3xx, or the typed or untyped API error.
   */
  #responseError(
    reply: Reply,
    exchange: Exchange,
  ): { readonly error: Error; readonly identity: RequestIdentity } {
    const { spec } = exchange;
    const identity = this.#scrubIdentity(exchange.identity());
    if (reply.isRedirect) {
      return { error: this.unexpected(reply, exchange, { identity }), identity };
    }
    const { type: bodyType, object: body } = reply.typed;
    const retryAfter = this.retryAfter(reply);
    const meta = redactMeta(metaOf(reply, spec.idempotencyKey), this.#secret);
    const classified = classifyResponse(reply, bodyType, body);
    const performedId = exchange.performedSearchId;
    const shownPerformedId = performedId === null ? null : this.#scrub(performedId);
    const bodyMessage =
      classified.typedMessage === null
        ? untypedMessage(reply, body, retryAfter, (text) => this.#scrub(text))
        : this.#scrub(classified.typedMessage);
    const message =
      bodyMessage +
      trailingHint(classified.errorClass, classified.typedMessage, reply, body, retryAfter) +
      // A typed `not_found` means the search is gone, so advice to wait for it would only 404 again.
      searchKnownSuffix(classified.errorClass === NotFoundError ? null : shownPerformedId) +
      requestSuffix(identity);
    exchange.searchState?.rememberResponse(meta, identity);
    const contentType = contentTypeOf(reply);
    const error = makeError(
      classified.errorClass,
      message,
      {
        statusCode: reply.status,
        type: bodyType === null ? null : this.#scrub(bodyType),
        requestIds: identity.requestIds,
        rayIds: identity.rayIds,
        attempts: exchange.attemptNumber,
        idempotencyKey: spec.idempotencyKey ?? undefined,
        contentType:
          bodyType === null
            ? contentType === null
              ? undefined
              : this.#scrub(contentType)
            : undefined,
        bodyExcerpt: bodyType === null ? bodyExcerpt(reply.body, this.#secret) : undefined,
        retryable: classified.retryable && performedId === null,
        retryAfter: retryAfter ?? undefined,
        ...metaFields(meta, identity.requestIds),
        searchId: exchange.searchId === null ? undefined : this.#scrub(exchange.searchId),
      },
      undefined,
      this.#secret,
    );
    if (error instanceof MethodNotAllowedError) {
      const allow = reply.header('Allow');
      setFields(error, { allow: allow === null ? undefined : this.#scrub(allow) });
    } else if (error instanceof ValidationError) {
      setFields(error, { fieldErrors: this.#scrubFieldErrors(body?.['errors']) });
    }
    return { error, identity };
  }

  /**
   * The error the last attempt of a request ended with on its own: the response's error, or the connection or
   * timeout error of an attempt that got no whole response. It is the cause of an outcome-unknown error that a
   * bound raises after that attempt; undefined before any attempt.
   */
  #lastAttemptError(exchange: Exchange): Error | undefined {
    const sent = exchange.lastSent;
    if (sent?.kind === 'whole') {
      return sent.reply.status >= 300 ? this.#responseError(sent.reply, exchange).error : undefined;
    }
    // Every request makes an attempt before a bound can end it, so `sent` is null only for a caller's own misuse.
    return sent === null ? undefined : this.#connectionError(exchange, sent);
  }

  /**
   * Builds the error for a response the SDK can't use: a 3xx, or a body that doesn't decode.
   *
   * @param reply - The response.
   * @param exchange - The request it answered.
   * @param detail - The decode failure as `cause`; the key a POST must be resent with, named in the message;
   * and the identity to report, when the caller has already refined it.
   */
  unexpected(
    reply: Reply,
    exchange: Exchange,
    detail: {
      readonly cause?: unknown;
      readonly resendKey?: string | null;
      readonly identity?: RequestIdentity;
    } = {},
  ): UnexpectedResponseError {
    const { spec } = exchange;
    const identity = this.#scrubIdentity(detail.identity ?? exchange.identity());
    const performedId = exchange.performedSearchId;
    const shownPerformedId = performedId === null ? null : this.#scrub(performedId);
    const location = reply.isRedirect ? reply.header('Location') : null;
    const shownLocation = location === null ? null : this.#scrub(location);
    const encoding = reply.undecodedEncoding;
    const shownEncoding = encoding === null ? null : this.#scrub(encoding);
    const message = reply.isRedirect
      ? redirectMessage(shownLocation, identity, shownPerformedId)
      : decodeFailureMessage(
          reply.status,
          identity,
          detail.resendKey ?? null,
          shownEncoding,
          shownPerformedId,
        );
    return unexpectedResponseError(message, {
      status: reply.status,
      identity,
      meta: redactMeta(metaOf(reply, spec.idempotencyKey), this.#secret),
      attempts: exchange.attemptNumber,
      key: spec.idempotencyKey,
      contentType: contentTypeOf(reply),
      excerpt: bodyExcerpt(reply.body, this.#secret),
      location,
      retryAfter: this.retryAfter(reply),
      searchId: exchange.searchId,
      retryable: performedId === null ? undefined : false,
      cause: detail.cause,
      secret: this.#secret,
    });
  }

  /**
   * Builds the error of a call whose time limit passed.
   *
   * @param exchange - The request that ran out of time.
   * @param reply - The last response, or null when none arrived.
   * @returns A wait-timeout error once the search is known, an outcome-unknown error for an ambiguous POST, the
   * 429's own error for a rate-limited call, and a timeout otherwise.
   */
  deadline(exchange: Exchange, reply: Reply | null): Error {
    const { spec } = exchange;
    const state = exchange.searchState;
    const knownId = exchange.searchId;
    const { meta, retryAfter } = this.#answer(exchange, reply, spec.idempotencyKey);
    if (knownId !== null) {
      const beforeAnyAttempt = exchange.attemptNumber === 0;
      return waitTimeoutError(knownId, {
        key: spec.idempotencyKey,
        lastSearch: state?.lastSearch ?? null,
        identity: beforeAnyAttempt
          ? (state?.lastIdentity ?? null)
          : this.#scrubIdentity(exchange.identity()),
        // Before this request's first attempt the last response is the previous request's; after one, it is this
        // request's last response, and a request that got none carries none.
        meta: beforeAnyAttempt ? (state?.lastMeta ?? null) : this.#scrubMeta(meta),
        retryAfter: beforeAnyAttempt ? (state?.lastRetryAfter ?? null) : retryAfter,
        secret: this.#secret,
      });
    }
    // Only a POST whose outcome is unknown can end this way; once the search ID is known, a wait ends above.
    const pending = exchange.ambiguousPost;
    if (pending !== null) {
      return this.outcomeUnknown(exchange, pending, reply, this.#lastAttemptError(exchange));
    }
    if (reply?.status === 429) {
      return this.errorFor(reply, exchange);
    }
    const identity = this.#scrubIdentity(exchange.identity());
    const shownMeta = this.#scrubMeta(meta);
    return makeError(
      APITimeoutError,
      deadlineMessage(identity),
      {
        ...metaFields(shownMeta, identity.requestIds),
        retryAfter: retryAfter ?? undefined,
        requestIds: identity.requestIds,
        rayIds: identity.rayIds,
        attempts: exchange.attemptNumber,
        idempotencyKey: spec.idempotencyKey ?? undefined,
      },
      undefined,
      this.#secret,
    );
  }

  /**
   * Builds the error of an attempt that got no whole response, once the retries are used up.
   *
   * @param exchange - The request.
   * @param sent - The failed attempt.
   * @returns A timeout or connection error; an outcome-unknown error for an ambiguous POST.
   */
  connection(exchange: Exchange, sent: FailedSent): Error {
    const reply = sent.kind === 'partial' ? sent.reply : null;
    const failure = this.#connectionError(exchange, sent);
    const pending = exchange.ambiguousPost;
    return pending === null ? failure : this.outcomeUnknown(exchange, pending, reply, failure);
  }

  /** Builds the timeout or connection error of an attempt that got no whole response, with the stack's cause. */
  #connectionError(exchange: Exchange, sent: FailedSent): APIConnectionError {
    const { spec } = exchange;
    // A partial response is the request's last, recorded with its arrival time.
    const { meta, retryAfter } = this.#answer(exchange, null, spec.idempotencyKey);
    const performedId = exchange.performedSearchId;
    const identity = this.#scrubIdentity(exchange.identity());
    const shownPerformedId = performedId === null ? null : this.#scrub(performedId);
    const shownMeta = this.#scrubMeta(meta);
    return makeError(
      sent.timedOut ? APITimeoutError : APIConnectionError,
      connectionMessage(sent.timedOut, identity, shownPerformedId),
      {
        requestIds: identity.requestIds,
        rayIds: identity.rayIds,
        attempts: exchange.attemptNumber,
        idempotencyKey: spec.idempotencyKey ?? undefined,
        searchId: exchange.searchId === null ? undefined : this.#scrub(exchange.searchId),
        retryable: performedId === null ? undefined : false,
        ...metaFields(shownMeta, identity.requestIds),
        retryAfter: retryAfter ?? undefined,
      },
      sent.error,
      this.#secret,
    );
  }

  /**
   * Wraps the last error of an ambiguous POST /search in the outcome-unknown error.
   *
   * @param exchange - The POST.
   * @param pending - Its search state and key.
   * @param reply - The response the POST ended on, or null when its last attempt got none: then the request's last
   * response gives the metadata.
   * @param cause - The error the POST ended with.
   * @param identity - The identity to report; the exchange's own by default.
   * @returns The error to throw.
   */
  outcomeUnknown(
    exchange: Exchange,
    pending: PendingPost,
    reply: Reply | null,
    cause: unknown,
    identity: RequestIdentity = exchange.identity(),
  ): SearchOutcomeUnknownError {
    const { meta, retryAfter } = this.#answer(exchange, reply, pending.key);
    const last = reply ?? exchange.lastReply;
    const conflict = last?.status === 409 && last.typed.type === 'idempotency_key_in_progress';
    return outcomeUnknownError(pending, {
      attempts: exchange.attemptNumber,
      identity: this.#scrubIdentity(identity),
      meta: this.#scrubMeta(meta),
      retryAfter,
      conflict,
      cause,
      secret: this.#secret,
    });
  }
}
