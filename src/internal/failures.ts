import {
  type APIError,
  AuthenticationError,
  BadRequestError,
  IdempotencyKeyMismatchError,
  InsufficientCreditsError,
  InsufficientPlanError,
  MethodNotAllowedError,
  NotFoundError,
  RateLimitError,
  ServerError,
  UnknownEndpointError,
  ValidationError,
} from '../errors/api.ts';
import {
  SearchDeletedError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
} from '../errors/search.ts';
import { UnexpectedResponseError } from '../errors/transport.ts';
import type { RateLimit, ResponseMeta, Search } from '../models.ts';
import type { PendingPost } from './call.ts';
import { IDEMPOTENCY_KEY_RETENTION } from './defaults.ts';
import { type ErrorClass, makeError } from './make-error.ts';
import {
  deletedMessage,
  outcomeUnknownMessage,
  type RequestIdentity,
  waitTimeoutMessage,
} from './messages.ts';

/**
 * The metadata fields every error carries. The request ID is the response's, or else the last one the call saw, so a
 * timeout after an answered attempt still carries one.
 */
export function metaFields(
  meta: ResponseMeta | null,
  requestIds: readonly string[] = [],
): {
  readonly requestId: string | undefined;
  readonly rayId: string | undefined;
  readonly credits: number | undefined;
  readonly rateLimit: RateLimit | undefined;
} {
  return {
    requestId: meta?.requestId ?? requestIds.at(-1),
    rayId: meta?.rayId,
    credits: meta?.credits,
    rateLimit: meta?.rateLimit,
  };
}

/** Builds the error for a POST whose outcome is unknown. */
export function outcomeUnknownError(
  { state, key }: PendingPost,
  input: {
    readonly attempts: number;
    readonly identity: RequestIdentity;
    readonly meta: ResponseMeta | null;
    readonly retryAfter: number | null;
    readonly conflict: boolean;
    readonly cause: unknown;
  },
): SearchOutcomeUnknownError {
  const { identity, meta } = input;
  const searchId = state.searchId ?? undefined;
  return makeError(
    SearchOutcomeUnknownError,
    outcomeUnknownMessage({
      key,
      firstSentAt: state.firstSentAt,
      conflict: input.conflict,
      attempts: input.attempts,
      identity,
    }),
    {
      idempotencyKey: key,
      searchInputs: state.searchInputs,
      firstSentAt: new Date(state.firstSentAt),
      retryBefore: new Date(state.firstSentAt + IDEMPOTENCY_KEY_RETENTION),
      attempts: input.attempts,
      requestIds: identity.requestIds,
      rayIds: identity.rayIds,
      ...metaFields(meta, identity.requestIds),
      retryAfter: input.retryAfter ?? undefined,
      searchId,
    },
    input.cause,
  );
}

/** Builds the error for a wait that outlived its bound. */
export function waitTimeoutError(
  searchId: string,
  input: {
    readonly key: string | null;
    readonly lastSearch: Search | null;
    readonly identity: RequestIdentity | null;
    readonly meta: ResponseMeta | null;
    readonly retryAfter: number | null;
  },
): SearchWaitTimeoutError {
  const { identity, meta } = input;
  return makeError(
    SearchWaitTimeoutError,
    waitTimeoutMessage(searchId, identity),
    {
      searchId,
      lastSearch: input.lastSearch ?? undefined,
      idempotencyKey: input.key ?? undefined,
      ...metaFields(meta, identity?.requestIds),
      retryAfter: input.retryAfter ?? undefined,
    },
    undefined,
  );
}

/** Builds the error for a search that is deleted. */
export function deletedError(
  searchId: string,
  input: {
    readonly key: string | null;
    readonly identity: RequestIdentity;
    readonly meta: ResponseMeta;
    readonly whileWaiting: boolean;
    readonly retryAfter: number | null;
  },
): SearchDeletedError {
  const { identity, meta } = input;
  return makeError(
    SearchDeletedError,
    deletedMessage(searchId, identity, input.whileWaiting),
    {
      searchId,
      idempotencyKey: input.key ?? undefined,
      ...metaFields(meta, identity.requestIds),
      retryAfter: input.retryAfter ?? undefined,
    },
    undefined,
  );
}

/** Builds the error for a response the SDK can't use. */
export function unexpectedResponseError(
  message: string,
  input: {
    readonly status: number;
    readonly identity: RequestIdentity;
    readonly meta: ResponseMeta;
    readonly attempts: number;
    readonly key: string | null;
    readonly contentType: string | null;
    readonly excerpt: string;
    readonly location?: string | null;
    readonly retryAfter?: number | null;
    readonly searchId?: string | null;
    readonly retryable?: boolean | undefined;
    readonly cause?: unknown;
  },
): UnexpectedResponseError {
  const { identity, meta } = input;
  return makeError(
    UnexpectedResponseError,
    message,
    {
      statusCode: input.status,
      requestIds: identity.requestIds,
      rayIds: identity.rayIds,
      attempts: input.attempts,
      idempotencyKey: input.key ?? undefined,
      contentType: input.contentType ?? undefined,
      bodyExcerpt: input.excerpt,
      location: input.location ?? undefined,
      ...metaFields(meta, identity.requestIds),
      retryAfter: input.retryAfter ?? undefined,
      searchId: input.searchId ?? undefined,
      retryable: input.retryable,
    },
    input.cause,
  );
}

/** The error class of each typed `status` the API sends. */
export const TYPED_ERRORS: ReadonlyMap<string, ErrorClass<APIError>> = new Map([
  ['missing_api_key', AuthenticationError],
  ['api_access_disabled', AuthenticationError],
  ['invalid_api_key', AuthenticationError],
  ['insufficient_plan', InsufficientPlanError],
  ['insufficient_credits', InsufficientCreditsError],
  ['invalid_body', BadRequestError],
  ['not_found', NotFoundError],
  ['unknown_endpoint', UnknownEndpointError],
  ['method_not_allowed', MethodNotAllowedError],
  ['validation', ValidationError],
  ['idempotency_key_mismatch', IdempotencyKeyMismatchError],
  ['rate_limit_exceeded', RateLimitError],
  ['internal_server', ServerError],
]);
