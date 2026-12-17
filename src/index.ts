/**
 * The TypeScript and JavaScript client for the AlsoAsked API.
 *
 * @packageDocumentation
 */
export { AlsoAskedClient } from './client.ts';
export {
  Environment,
  PlanType,
  QueryStatus,
  SearchStatus,
  WebhookEventType,
  WebhookFormat,
  WebhookVerificationReason,
} from './enums.ts';
export {
  APIError,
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
} from './errors/api.ts';
export {
  AlsoAskedError,
  ConfigurationError,
  InvalidArgumentError,
  isAlsoAskedError,
} from './errors/base.ts';
export {
  SearchDeletedError,
  SearchOutcomeUnknownError,
  SearchWaitTimeoutError,
} from './errors/search.ts';
export {
  APIConnectionError,
  APITimeoutError,
  UnexpectedResponseError,
} from './errors/transport.ts';
export {
  WebhookBodyTooLargeError,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} from './errors/webhook.ts';
export { Language, Region } from './locales.ts';
export type {
  Account,
  Coordinates,
  FieldError,
  Query,
  RateLimit,
  ResponseMeta,
  Result,
  Search,
  SearchPage,
  SearchSummary,
  WebhookEvent,
} from './models.ts';
export type { ClientOptions, FetchLike, SearchInputs, SearchOptions } from './options.ts';
export { verifyWebhook, type WebhookRequest } from './webhooks.ts';
