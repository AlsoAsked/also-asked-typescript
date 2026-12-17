/** A logging callback supplied by the caller. */
export type Logger = (message: string) => void;

/**
 * Calls the logger, dropping any exception it throws so a diagnostic hook cannot lose a response, a search ID or
 * an idempotency key.
 *
 * @param logger - The hook, or null for none.
 * @param message - The diagnostic line.
 */
export function logMessage(logger: Logger | null, message: string): void {
  if (logger === null) {
    return;
  }
  try {
    logger(message);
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
