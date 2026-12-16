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
import { redactIdentity, redactMeta, redactSecret } from './redact.ts';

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
    readonly secret?: string | undefined;
  },
): SearchOutcomeUnknownError {
  const secret = input.secret ?? '';
  const identity = redactIdentity(input.identity, secret);
  const meta = input.meta === null ? null : redactMeta(input.meta, secret);
  const searchId = state.searchId === null ? undefined : redactSecret(state.searchId, secret);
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
    secret,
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
    readonly secret?: string | undefined;
  },
): SearchWaitTimeoutError {
  const secret = input.secret ?? '';
  const shownSearchId = redactSecret(searchId, secret);
  const identity = input.identity === null ? null : redactIdentity(input.identity, secret);
  const meta = input.meta === null ? null : redactMeta(input.meta, secret);
  return makeError(
    SearchWaitTimeoutError,
    waitTimeoutMessage(shownSearchId, identity),
    {
      searchId: shownSearchId,
      lastSearch: input.lastSearch ?? undefined,
      idempotencyKey: input.key ?? undefined,
      ...metaFields(meta, identity?.requestIds),
      retryAfter: input.retryAfter ?? undefined,
    },
    undefined,
    secret,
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
    readonly secret?: string | undefined;
  },
): SearchDeletedError {
  const secret = input.secret ?? '';
  const shownSearchId = redactSecret(searchId, secret);
  const identity = redactIdentity(input.identity, secret);
  const meta = redactMeta(input.meta, secret);
  return makeError(
    SearchDeletedError,
    deletedMessage(shownSearchId, identity, input.whileWaiting),
    {
      searchId: shownSearchId,
      idempotencyKey: input.key ?? undefined,
      ...metaFields(meta, identity.requestIds),
      retryAfter: input.retryAfter ?? undefined,
    },
    undefined,
    secret,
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
    readonly secret?: string | undefined;
  },
): UnexpectedResponseError {
  const secret = input.secret ?? '';
  const identity = redactIdentity(input.identity, secret);
  const meta = redactMeta(input.meta, secret);
  const contentType = input.contentType === null ? null : redactSecret(input.contentType, secret);
  const location =
    input.location === null || input.location === undefined
      ? undefined
      : redactSecret(input.location, secret);
  const searchId =
    input.searchId === null || input.searchId === undefined
      ? undefined
      : redactSecret(input.searchId, secret);
  return makeError(
    UnexpectedResponseError,
    message,
    {
      statusCode: input.status,
      requestIds: identity.requestIds,
      rayIds: identity.rayIds,
      attempts: input.attempts,
      idempotencyKey: input.key ?? undefined,
      contentType: contentType ?? undefined,
      bodyExcerpt: redactSecret(input.excerpt, secret),
      location,
      ...metaFields(meta, identity.requestIds),
      retryAfter: input.retryAfter ?? undefined,
      searchId,
      retryable: input.retryable,
    },
    input.cause,
    secret,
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
