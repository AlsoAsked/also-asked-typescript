import type { AlsoAskedError } from '../errors/base.ts';

/** The fields of an error, set by the SDK after it creates the error. `undefined` leaves a field absent. */
export type ErrorFields = Readonly<Record<string, unknown>>;

/** The constructor shape every SDK error class shares. */
export type ErrorClass<E extends AlsoAskedError> = new (
  message: string,
  options?: ErrorOptions,
) => E;

function frozen(value: readonly unknown[]): readonly unknown[] {
  return Object.freeze([...value]);
}

/**
 * Creates an error and sets its fields as own, enumerable, read-only properties, so the error's JSON form
 * keeps them and drops the transport `cause`.
 *
 * @param errorClass - The class to create.
 * @param message - The error's message.
 * @param fields - The error's fields; those that are `undefined` are left out.
 * @param cause - The stack's error, kept as `cause`.
 * @returns The error.
 */
export function makeError<E extends AlsoAskedError>(
  errorClass: ErrorClass<E>,
  message: string,
  fields: ErrorFields = {},
  cause?: unknown,
): E {
  const error = cause === undefined ? new errorClass(message) : new errorClass(message, { cause });
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) {
      Object.defineProperty(error, name, {
        value: Array.isArray(value) ? frozen(value) : value,
        enumerable: true,
        configurable: true,
      });
    }
  }
  return error;
}
