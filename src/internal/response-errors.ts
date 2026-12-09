import {
  type APIError,
  APIError as ApiError,
  MethodNotAllowedError,
  RateLimitError,
  UnknownEndpointError,
  ValidationError,
} from '../errors/api.ts';
import type { SearchOutcomeUnknownError } from '../errors/search.ts';
import type { UnexpectedResponseError } from '../errors/transport.ts';
import type { ResponseMeta } from '../models.ts';
import type { Call, SearchState } from './call.ts';
import { decodeFieldErrors, typedBody } from './decode.ts';
import {
  metaFields,
  outcomeUnknownError,
  TYPED_ERRORS,
  unexpectedResponseError,
} from './failures.ts';
import { makeError } from './make-error.ts';
import {
  bodyExcerpt,
  decodeFailureMessage,
  type RequestIdentity,
  requestSuffix,
} from './messages.ts';
import { parseRetryAfter, type Reply, responseMeta } from './reply.ts';

const PROVES_NO_SEARCH: ReadonlySet<string> = new Set([
  'invalid_body',
  'insufficient_credits',
  'validation',
  'idempotency_key_mismatch',
]);
const UNKNOWN_ENDPOINT_HINT =
  ' Check that the base URL includes the API version, for example https://alsoaskedapi.com/v1.1.';

/**
 * Returns the response's metadata, with the search's key and whether the server replayed it.
 *
 * @param reply - The response.
 * @param key - The idempotency key the call sent.
 * @returns The metadata.
 */
export function metaOf(reply: Reply, key: string | null): ResponseMeta {
  return responseMeta(reply, key ?? undefined, reply.header('Idempotent-Replayed') === 'true');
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
): string {
  const { status } = reply;
  const text = String(status);
  const contentType = contentTypeOf(reply);
  if (body !== null) {
    if (typeof body['status'] === 'number') {
      const code =
        typeof body['error_code'] === 'number' || typeof body['error_code'] === 'string'
          ? String(body['error_code'])
          : 'unknown';
      const ray =
        reply.header('CF-Ray') ?? (typeof body['ray_id'] === 'string' ? body['ray_id'] : 'unknown');
      if (status === 429 && retryAfter !== null) {
        return `Cloudflare returned error ${code} (${text}). Ray ID ${ray}. Retry after ${seconds(retryAfter)} seconds.`;
      }
      return `Cloudflare returned error ${code} (${text}). Ray ID ${ray}.`;
    }
    if (typeof body['message'] === 'string') {
      return body['message'];
    }
  }
  if (status === 404 || status === 405) {
    return `The AlsoAsked API didn't send this ${text} response. Check the base URL and the HTTP method.`;
  }
  if (status === 403) {
    return `The request was blocked before it reached the AlsoAsked API (${text}, ${contentType ?? 'no content type'}).`;
  }
  if (contentType === null) {
    return `The AlsoAsked API returned ${text} with an empty body.`;
  }
  return `The AlsoAsked API returned ${text} with a ${contentType} body.`;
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

function waitSentence(
  errorClass: new (message: string) => APIError,
  typedMessage: string | null,
  reply: Reply,
  body: Readonly<Record<string, unknown>> | null,
  retryAfter: number | null,
): string {
  if (errorClass === UnknownEndpointError) {
    return UNKNOWN_ENDPOINT_HINT;
  }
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
  readonly errorClass: new (message: string) => APIError;
  readonly retryable: boolean;
  readonly typedMessage: string | null;
}

function classifyResponse(
  reply: Reply,
  bodyType: string | null,
  body: Readonly<Record<string, unknown>> | null,
): Classified {
  let retryable = reply.status >= 500 && reply.status !== 525 && reply.status !== 526;
  if (bodyType === null) {
    return reply.status === 429
      ? { errorClass: RateLimitError, retryable: true, typedMessage: null }
      : { errorClass: ApiError, retryable, typedMessage: null };
  }
  const errorClass = TYPED_ERRORS.get(bodyType) ?? ApiError;
  if (bodyType === 'rate_limit_exceeded' || bodyType === 'internal_server') {
    retryable = true;
  } else if (errorClass !== ApiError) {
    retryable = false;
  }
  const raw = body?.['message'];
  return { errorClass, retryable, typedMessage: typeof raw === 'string' ? raw : null };
}

/** Builds and raises the errors that come from received responses. */
export class ResponseErrors {
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Returns the identity of the request a response answered. */
  identityOf(reply: Reply, call: Call): RequestIdentity {
    return { ...call.identity(), lastResponseAt: reply.arrivedAt };
  }

  /** Returns the body's `status` when it is a string. */
  typedStatus(reply: Reply): string | null {
    return typedBody(reply.body).type;
  }

  /** Returns the parsed Retry-After, in milliseconds. */
  retryAfter(reply: Reply): number | null {
    return parseRetryAfter(reply, this.#now());
  }

  /**
   * Builds the contract's error for a response that isn't a success.
   *
   * @param reply - The response.
   * @param call - The call it answered.
   * @returns The error to throw; an outcome-unknown error when an earlier attempt was ambiguous.
   */
  errorFor(reply: Reply, call: Call): Error {
    let identity = this.identityOf(reply, call);
    const state = call.searchState;
    if (reply.status >= 300 && reply.status < 400) {
      const redirect = this.unexpected(reply, call, null, null, identity);
      return state?.ambiguous === true && call.idempotencyKey !== null
        ? this.outcomeUnknown(state, redirect, reply, call.attemptNumber, identity)
        : redirect;
    }
    const { type: bodyType, object: body } = typedBody(reply.body);
    const retryAfter = this.retryAfter(reply);
    let meta = metaOf(reply, call.idempotencyKey);
    if (meta.rayId === undefined && body !== null && typeof body['ray_id'] === 'string') {
      meta = { ...meta, rayId: body['ray_id'] };
      if (identity.rayIds.length === 0) {
        identity = { ...identity, rayIds: [body['ray_id']] };
      }
    }
    const classified = classifyResponse(reply, bodyType, body);
    const message =
      (classified.typedMessage ?? untypedMessage(reply, body, retryAfter)) +
      waitSentence(classified.errorClass, classified.typedMessage, reply, body, retryAfter) +
      requestSuffix(identity);
    if (state !== null) {
      state.lastMeta = meta;
      state.lastIdentity = identity;
    }
    const error = makeError(classified.errorClass, message, {
      statusCode: reply.status,
      type: bodyType,
      requestIds: identity.requestIds,
      rayIds: identity.rayIds,
      attempts: call.attemptNumber,
      idempotencyKey: call.idempotencyKey ?? undefined,
      contentType: bodyType === null ? (contentTypeOf(reply) ?? undefined) : undefined,
      bodyExcerpt: bodyType === null ? bodyExcerpt(reply.body) : undefined,
      retryable: classified.retryable,
      retryAfter: retryAfter ?? undefined,
      ...metaFields(meta),
      searchId: call.searchId ?? state?.searchId ?? undefined,
      allow:
        classified.errorClass === MethodNotAllowedError
          ? (reply.header('Allow') ?? undefined)
          : undefined,
      fieldErrors:
        classified.errorClass === ValidationError ? decodeFieldErrors(body?.['errors']) : undefined,
    });
    if (
      state?.ambiguous === true &&
      call.idempotencyKey !== null &&
      !(bodyType !== null && PROVES_NO_SEARCH.has(bodyType))
    ) {
      return this.outcomeUnknown(state, error, reply, call.attemptNumber, identity);
    }
    return error;
  }

  /** Builds the error for a response the SDK can't use: a 3xx, or a body that doesn't decode. */
  unexpected(
    reply: Reply,
    call: Call,
    cause: unknown,
    resendKey: string | null = null,
    identity: RequestIdentity = this.identityOf(reply, call),
  ): UnexpectedResponseError {
    const state = call.searchState;
    let message: string;
    if (reply.status >= 300 && reply.status < 400) {
      const location = reply.header('Location');
      message =
        (location === null
          ? 'The API redirected without a Location header; redirects are never followed.'
          : `The API redirected to ${location}; redirects are never followed.`) +
        requestSuffix(identity);
    } else {
      message = decodeFailureMessage(reply.status, identity, resendKey);
    }
    return unexpectedResponseError(message, {
      status: reply.status,
      identity,
      meta: metaOf(reply, call.idempotencyKey),
      attempts: call.attemptNumber,
      key: call.idempotencyKey,
      contentType: contentTypeOf(reply),
      excerpt: bodyExcerpt(reply.body),
      location: reply.header('Location'),
      retryAfter: this.retryAfter(reply),
      searchId: state?.searchId ?? null,
      cause,
    });
  }

  /** Wraps the last error of an ambiguous POST /search in the outcome-unknown error. */
  outcomeUnknown(
    state: SearchState,
    cause: unknown,
    reply: Reply | null,
    attempts: number,
    identity: RequestIdentity,
  ): SearchOutcomeUnknownError {
    return outcomeUnknownError(state, {
      attempts,
      identity,
      meta: reply === null ? null : metaOf(reply, state.idempotencyKey),
      retryAfter: reply === null ? null : this.retryAfter(reply),
      cause,
    });
  }
}
