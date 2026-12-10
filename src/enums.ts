/**
 * The status of a search.
 *
 * @remarks
 * A `status` property keeps the raw string, so a value this SDK version doesn't know still arrives; compare it
 * with these constants and keep a default branch.
 *
 * @public
 */
export const SearchStatus = {
  /** `queueing`: the search is waiting to start. */
  QUEUEING: 'queueing',
  /** `pending`: the search has been accepted. */
  PENDING: 'pending',
  /** `running`: the search is running. */
  RUNNING: 'running',
  /** `fetching`: the search is fetching results. */
  FETCHING: 'fetching',
  /** `error`: the search ended with an error. */
  ERROR: 'error',
  /** `no_results`: the search ended with no results. */
  NO_RESULTS: 'no_results',
  /** `success`: the search ended with results. */
  SUCCESS: 'success',
} as const;

/**
 * A search status: one of {@link (SearchStatus:variable)}'s values, or a raw string this SDK version doesn't know.
 *
 * @public
 */
export type SearchStatus = (typeof SearchStatus)[keyof typeof SearchStatus] | (string & {});

/**
 * The status of one term of a search.
 *
 * @public
 */
export const QueryStatus = {
  /** `success`: the term has results. */
  SUCCESS: 'success',
  /** `no_results`: the term has no results. */
  NO_RESULTS: 'no_results',
  /** `error`: the term failed. */
  ERROR: 'error',
} as const;

/**
 * A query status: one of {@link (QueryStatus:variable)}'s values, or a raw string this SDK version doesn't know.
 *
 * @public
 */
export type QueryStatus = (typeof QueryStatus)[keyof typeof QueryStatus] | (string & {});

/**
 * The type of a webhook event, from the signed body's `event_type`.
 *
 * @public
 */
export const WebhookEventType = {
  /** `search_created`: a search was created. */
  SEARCH_CREATED: 'search_created',
  /** `search_started`: a search started. */
  SEARCH_STARTED: 'search_started',
  /** `search_succeeded`: a search completed. */
  SEARCH_SUCCEEDED: 'search_succeeded',
  /** `search_failed`: a search failed. */
  SEARCH_FAILED: 'search_failed',
} as const;

/**
 * A webhook event type: one of {@link (WebhookEventType:variable)}'s values, or a raw string this SDK version
 * doesn't know.
 *
 * @public
 */
export type WebhookEventType =
  | (typeof WebhookEventType)[keyof typeof WebhookEventType]
  | (string & {});

/**
 * Live or sandbox.
 *
 * @public
 */
export const Environment = {
  /** `live`: searches use credits and return real results. */
  LIVE: 'live',
  /** `sandbox`: searches use sandbox credits and return generated results. */
  SANDBOX: 'sandbox',
} as const;

/**
 * An environment: one of {@link (Environment:variable)}'s values, or a raw string this SDK version doesn't know.
 *
 * @public
 */
export type Environment = (typeof Environment)[keyof typeof Environment] | (string & {});

/**
 * The account's plan.
 *
 * @public
 */
export const PlanType = {
  /** `free`. */
  FREE: 'free',
  /** `basic`. */
  BASIC: 'basic',
  /** `lite`. */
  LITE: 'lite',
  /** `pro`. */
  PRO: 'pro',
} as const;

/**
 * A plan type: one of {@link (PlanType:variable)}'s values, or a raw string this SDK version doesn't know.
 *
 * @public
 */
export type PlanType = (typeof PlanType)[keyof typeof PlanType] | (string & {});

/**
 * The format of a webhook body.
 *
 * @public
 */
export const WebhookFormat = {
  /** `v1`: a body from an API v1 search, parsed best-effort. */
  V1: 'v1',
  /** `v1.1`: a body with `event_id`, `event_type` and `environment`. */
  V1_1: 'v1.1',
} as const;

/**
 * A webhook body format: one of {@link (WebhookFormat:variable)}'s values, or a raw string for a format a later API version adds.
 *
 * @public
 */
export type WebhookFormat = (typeof WebhookFormat)[keyof typeof WebhookFormat] | (string & {});

/**
 * Why a webhook delivery failed verification.
 *
 * @public
 */
export const WebhookVerificationReason = {
  /** `missing_header`: the signature or timestamp header is missing. */
  MISSING_HEADER: 'missing_header',
  /** `invalid_timestamp`: the timestamp isn't 1 to 12 ASCII digits. */
  INVALID_TIMESTAMP: 'invalid_timestamp',
  /** `invalid_signature_format`: the signature isn't 96 hex characters. */
  INVALID_SIGNATURE_FORMAT: 'invalid_signature_format',
  /** `signature_mismatch`: the signature doesn't match; the body was most likely parsed and re-serialised. */
  SIGNATURE_MISMATCH: 'signature_mismatch',
  /** `timestamp_outside_tolerance`: the delivery is authentic but more than 300 seconds old or ahead. */
  TIMESTAMP_OUTSIDE_TOLERANCE: 'timestamp_outside_tolerance',
} as const;

/**
 * A verification failure reason: one of {@link (WebhookVerificationReason:variable)}'s values, or a raw string for a reason a later version adds.
 *
 * @public
 */
export type WebhookVerificationReason =
  | (typeof WebhookVerificationReason)[keyof typeof WebhookVerificationReason]
  | (string & {});
