import type { ClientConfig } from './config.ts';
import type { Seams } from './seams.ts';

export const LIVE_BASE_URL = 'https://alsoaskedapi.com/v1.1';
export const SANDBOX_BASE_URL = 'https://sandbox.alsoaskedapi.com/v1.1';

/**
 * The SDK's defaults, matching `conformance/contract/defaults.json`: durations in milliseconds (the tolerance in
 * seconds), sizes in bytes, and the rest counts.
 */
export const REQUEST_TIMEOUT_SYNC_POST = 130_000;
export const REQUEST_TIMEOUT_OTHER = 30_000;
export const MAX_RETRIES = 2;
export const MAX_RETRY_WAIT = 60_000;
export const WAIT_TIMEOUT = 1_200_000;
export const BACKOFF_BASE = 1000;
export const BACKOFF_CAP = 8000;
export const CONFLICT_MINIMUM_WAIT = 1000;
export const CONFLICT_INTERVAL_CAP = 30_000;
export const START_SEARCH_CONFLICT_BUDGET = 15_000;
/** Time without body bytes before a body read fails; maps to the stack's read or idle timeout where it has one. */
export const BODY_INACTIVITY_LIMIT = 30_000;
export const SERVER_SYNCHRONOUS_WAIT = 90_000;
export const ASYNC_FIRST_MARGIN = 10_000;
export const POLL_GAPS: readonly number[] = [5000, 10_000, 20_000, 40_000];
export const POLL_INTERVAL = 60_000;
export const BODY_EXCERPT_LIMIT = 500;
export const WEBHOOK_MAX_BODY_BYTES = 1_073_741_824;
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const IDEMPOTENCY_KEY_RETENTION = 86_400_000;
export const IDEMPOTENCY_KEY_CLAIM_TIMEOUT = 360_000;
export const ITERATE_SEARCHES_COUNT = 100;
/** The jitter added to a `Retry-After` wait or a 409 wait: a uniform draw up to this many milliseconds. */
export const RETRY_AFTER_JITTER = 1000;

/**
 * The resolved options and limits of a constructed client, which the conformance construction check compares with
 * `defaults.json`, in seconds: the options from the client's own configuration and seams, and the limits the client
 * has no option for. Internal: only tests import it, and the package entry points don't export it.
 *
 * @param config - The configuration the client resolved.
 * @param seams - The seams the client holds.
 * @returns The values keyed by their contract names.
 */
export function defaultsDump(
  config: Pick<ClientConfig, 'requestTimeout' | 'maxRetries' | 'maxRetryWait'>,
  seams: Pick<Seams, 'bodyInactivityLimit'>,
): Record<string, unknown> {
  return {
    requestTimeout: {
      synchronousPerformSearchPost: (config.requestTimeout ?? REQUEST_TIMEOUT_SYNC_POST) / 1000,
      other: (config.requestTimeout ?? REQUEST_TIMEOUT_OTHER) / 1000,
    },
    maxRetries: config.maxRetries,
    maxRetryWait: config.maxRetryWait / 1000,
    waitTimeout: WAIT_TIMEOUT / 1000,
    backoffBase: BACKOFF_BASE / 1000,
    backoffCap: BACKOFF_CAP / 1000,
    retryAfterJitter: [0, RETRY_AFTER_JITTER / 1000],
    conflictMinimumWait: CONFLICT_MINIMUM_WAIT / 1000,
    conflictIntervalCap: CONFLICT_INTERVAL_CAP / 1000,
    startSearchConflictBudget: START_SEARCH_CONFLICT_BUDGET / 1000,
    bodyInactivityLimit: seams.bodyInactivityLimit / 1000,
    serverSynchronousWait: SERVER_SYNCHRONOUS_WAIT / 1000,
    asyncFirstMargin: ASYNC_FIRST_MARGIN / 1000,
    pollGaps: POLL_GAPS.map((gap) => gap / 1000),
    pollInterval: POLL_INTERVAL / 1000,
    bodyExcerptLength: BODY_EXCERPT_LIMIT,
    webhookMaxBodyBytes: WEBHOOK_MAX_BODY_BYTES,
    webhookTolerance: WEBHOOK_TOLERANCE_SECONDS,
    idempotencyKeyRetention: IDEMPOTENCY_KEY_RETENTION / 1000,
    idempotencyKeyClaimTimeout: IDEMPOTENCY_KEY_CLAIM_TIMEOUT / 1000,
    iterateSearchesCount: ITERATE_SEARCHES_COUNT,
  };
}
