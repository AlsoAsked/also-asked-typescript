/** A logging callback supplied by the caller. A returned promise is not awaited. */
export type Logger = (message: string) => unknown;

/**
 * Calls the logger, dropping any exception it throws so a diagnostic hook cannot lose a response, a search ID or
 * an idempotency key. An async logger is not awaited; a rejection from its returned promise is dropped.
 *
 * @param logger - The hook, or null for none.
 * @param message - The diagnostic line.
 */
export function logMessage(logger: Logger | null, message: string): void {
  if (logger === null) {
    return;
  }
  try {
    const result: unknown = logger(message);
    if (
      result !== null &&
      (typeof result === 'object' || typeof result === 'function') &&
      typeof (result as { readonly then?: unknown }).then === 'function'
    ) {
      Promise.resolve(result).catch(() => {
        // The logger is diagnostic only; an async logger's rejection must not escape the SDK.
      });
    }
  } catch {
    // The logger is diagnostic only; its failure must not escape the SDK.
  }
}

/**
 * Formats a duration in milliseconds as an integer.
 *
 * @param milliseconds - The duration.
 * @returns The whole milliseconds as text.
 */
export function wholeMilliseconds(milliseconds: number): string {
  return String(Math.round(milliseconds));
}
