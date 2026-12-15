import {
  BACKOFF_BASE,
  BACKOFF_CAP,
  CONFLICT_INTERVAL_CAP,
  CONFLICT_MINIMUM_WAIT,
  RETRY_AFTER_JITTER,
} from './defaults.ts';

/** A bound on the time a call may take, on the monotonic clock. */
export class Bound {
  readonly #monotonic: () => number;
  readonly #end: number;

  constructor(milliseconds: number, monotonic: () => number) {
    this.#monotonic = monotonic;
    this.#end = monotonic() + Math.max(0, milliseconds);
  }

  /** The milliseconds left, never below zero. */
  remaining(): number {
    return Math.max(0, this.#end - this.#monotonic());
  }

  /** Whether no time is left. */
  expired(): boolean {
    return this.remaining() <= 0;
  }
}

/**
 * Whether a 5xx status (500 through 599) is retried. 525 and 526 are Cloudflare's failed TLS handshake and
 * invalid certificate toward the origin: a retry meets the same fault, so they are raised at once. A status of
 * 600 or more is not a 5xx.
 *
 * @param status - The response's HTTP status.
 * @returns True for a 5xx other than 525 and 526.
 */
export function isRetryableServerStatus(status: number): boolean {
  return status >= 500 && status <= 599 && status !== 525 && status !== 526;
}

/** What the policy decides for one response. */
export type Action =
  | { readonly kind: 'done' }
  | { readonly kind: 'raise' }
  | {
      readonly kind: 'retry';
      /** The sleep in milliseconds; calling it draws the jitter, so call it only for a retry that is slept. */
      delay(): number;
      readonly ambiguous: boolean;
      readonly conflict: boolean;
      readonly rateLimited: boolean;
    };

/** What the policy reads from a response. */
export interface Classification {
  readonly status: number;
  readonly typedStatus: string | null;
  readonly isPost: boolean;
  readonly poll: boolean;
  readonly retryAfter: number | null;
  readonly retryNumber: number;
  readonly conflictAttempt: number;
  readonly maxRetryWait: number;
}

/**
 * The jittered exponential backoff for a retry.
 *
 * @param retryNumber - The 1-based retry number.
 * @param draw - A value in [0, 1).
 * @returns Milliseconds to sleep.
 */
export function backoff(retryNumber: number, draw: number): number {
  const cap = Math.min(BACKOFF_CAP, BACKOFF_BASE * 2 ** (retryNumber - 1));
  return cap * (0.5 + 0.5 * draw);
}

/**
 * Classifies one response (CONTRACT.md: Retries, timeouts and deadlines).
 *
 * @param input - The response's class and the call's budgets.
 * @param draw - A function returning a value in [0, 1) for jitter.
 * @returns Done, raise or retry.
 */
export function classify(input: Classification, draw: () => number): Action {
  const { status } = input;
  if (status >= 200 && status < 300) {
    return { kind: 'done' };
  }
  if (status >= 300 && status < 400) {
    return { kind: 'raise' };
  }
  if (status === 409 && input.isPost && input.typedStatus === 'idempotency_key_in_progress') {
    const raw =
      Math.max(input.retryAfter ?? 0, CONFLICT_MINIMUM_WAIT) * 2 ** (input.conflictAttempt - 1);
    return {
      kind: 'retry',
      delay: () => Math.min(raw, CONFLICT_INTERVAL_CAP) + draw() * RETRY_AFTER_JITTER,
      ambiguous: true,
      conflict: true,
      rateLimited: false,
    };
  }
  if (status === 429) {
    if (!input.poll && input.retryAfter !== null && input.retryAfter > input.maxRetryWait) {
      return { kind: 'raise' };
    }
    const { retryAfter } = input;
    const delay = () =>
      retryAfter === null
        ? backoff(input.retryNumber, draw())
        : retryAfter + draw() * RETRY_AFTER_JITTER;
    return { kind: 'retry', delay, ambiguous: false, conflict: false, rateLimited: true };
  }
  if (isRetryableServerStatus(status)) {
    return {
      kind: 'retry',
      delay: () => backoff(input.retryNumber, draw()),
      ambiguous: input.isPost && input.typedStatus !== 'internal_server',
      conflict: false,
      rateLimited: false,
    };
  }
  return { kind: 'raise' };
}

/**
 * Cuts a sleep at the earliest active bound.
 *
 * @param delay - The requested sleep, in milliseconds.
 * @param bounds - The active bounds; `null` entries are inactive.
 * @returns The sleep, and whether a bound cut it short.
 */
export function boundedDelay(
  delay: number,
  bounds: readonly (Bound | null)[],
): { readonly sleep: number; readonly cut: boolean } {
  let remaining: number | null = null;
  for (const bound of bounds) {
    if (bound !== null) {
      const left = bound.remaining();
      remaining = remaining === null ? left : Math.min(remaining, left);
    }
  }
  if (remaining !== null && delay >= remaining) {
    return { sleep: Math.max(0, remaining), cut: true };
  }
  return { sleep: delay, cut: false };
}
