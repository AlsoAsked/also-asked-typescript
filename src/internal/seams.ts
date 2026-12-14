import type { ClientConfig } from './config.ts';
import { BODY_INACTIVITY_LIMIT } from './defaults.ts';

/**
 * The internal seams of a client: clock, sleep, timers, randomness, key generation, the body inactivity limit
 * and observers of each attempt's time-to-headers limit and of the resolved configuration. Only tests replace
 * them, through `withSeams` in `client.ts`; none is public API.
 */
export interface Seams {
  /** The wall clock, in milliseconds since the epoch. */
  now(): number;
  /** The monotonic clock, in milliseconds. */
  monotonic(): number;
  /** Sleeps for `ms` milliseconds; rejects with the signal's reason when it aborts first. */
  sleep(ms: number, signal: AbortSignal | undefined): Promise<void>;
  /** Calls `callback` after `ms` milliseconds; returns the function that cancels it. */
  setTimer(ms: number, callback: () => void): () => void;
  /** A uniform value in [0, 1). */
  random(): number;
  /** A new idempotency key. */
  newKey(): string;
  /** The longest gap without body bytes, in milliseconds. */
  bodyInactivityLimit: number;
  /** Called with each attempt's time-to-headers limit, in milliseconds, before it is sent. */
  onAttempt: ((timeToHeaders: number) => void) | undefined;
  /** Called once with the configuration a client resolved, when it is constructed. */
  observeConfig: ((config: ClientConfig) => void) | undefined;
}

/** The longest delay `setTimeout` takes before it fires at once; longer waits are split into chunks. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Settles with `promise`, or rejects with the signal's reason (of any type) as soon as it aborts.
 *
 * @param promise - The work to wait for.
 * @param signal - The signal to race it against.
 * @returns What `promise` resolved to.
 */
export async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    // Rejects with the signal's reason, whatever it is, as `signal.throwIfAborted()` throws it.
    onAbort = () => {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- a signal's reason can be any value
      reject(signal.reason);
    };
    if (signal.aborted) {
      onAbort();
      onAbort = undefined;
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

async function realSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  signal?.throwIfAborted();
  let remaining = Math.max(0, ms);
  do {
    const chunk = Math.min(remaining, MAX_TIMER_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, chunk);
    });
    try {
      await (signal === undefined ? elapsed : raceAbort(elapsed, signal));
    } finally {
      clearTimeout(timer);
    }
    remaining -= chunk;
  } while (remaining > 0);
}

/**
 * The real clock, timers, randomness and key generator.
 *
 * @returns Seams backed by `Date`, `performance`, `setTimeout`, `Math.random` and `crypto.randomUUID`.
 */
export function realSeams(): Seams {
  return {
    now: () => Date.now(),
    monotonic: () => performance.now(),
    sleep: realSleep,
    setTimer: (ms, callback) => {
      let remaining = Math.max(0, ms);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = (): void => {
        const chunk = Math.min(remaining, MAX_TIMER_MS);
        timer = setTimeout(() => {
          remaining -= chunk;
          if (remaining > 0) {
            arm();
          } else {
            callback();
          }
        }, chunk);
      };
      arm();
      return () => {
        clearTimeout(timer);
      };
    },
    random: () => Math.random(),
    newKey: () => crypto.randomUUID(),
    bodyInactivityLimit: BODY_INACTIVITY_LIMIT,
    onAttempt: undefined,
    observeConfig: undefined,
  };
}
