import { BODY_INACTIVITY_LIMIT } from './defaults.ts';

/**
 * The internal seams of a client: clock, sleep, timers, randomness, key generation, the body inactivity limit
 * and an observer of each attempt's time-to-headers limit. Only tests replace them, through
 * {@link seamsKey}; none is public API.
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
}

/** The property key under which a test hands a replacement {@link Seams} to the client constructor. */
export const seamsKey: symbol = Symbol.for('alsoasked.seams');

/**
 * Returns the error an aborted signal stands for: its reason, or the standard `AbortError`.
 *
 * @param signal - An aborted signal.
 * @returns The error to throw.
 */
export function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('This operation was aborted', 'AbortError');
}

/**
 * Checks that a value a test handed to the constructor has the shape of {@link Seams}.
 *
 * @param value - The value found under {@link seamsKey}.
 * @returns Whether it is a set of seams.
 */
export function isSeams(value: unknown): value is Seams {
  return (
    typeof value === 'object' &&
    value !== null &&
    'now' in value &&
    'sleep' in value &&
    'setTimer' in value
  );
}

async function realSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
    return;
  }
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([elapsed, aborted]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  }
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
      const timer = setTimeout(callback, ms);
      return () => {
        clearTimeout(timer);
      };
    },
    random: () => Math.random(),
    newKey: () => crypto.randomUUID(),
    bodyInactivityLimit: BODY_INACTIVITY_LIMIT,
    onAttempt: undefined,
  };
}
