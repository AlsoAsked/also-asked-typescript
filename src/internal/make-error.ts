import { type AlsoAskedError, isAlsoAskedError } from '../errors/base.ts';
import { redactSecret } from './redact.ts';

/** The constructor shape every SDK error class shares. */
export type ErrorClass<E extends AlsoAskedError> = new (
  message: string,
  options?: ErrorOptions,
) => E;

/**
 * The fields an error class declares, as the optional values `makeError` takes: a field the class doesn't
 * declare is a compile error, and one that is `undefined` is left off the error.
 */
export type ErrorFields<E extends AlsoAskedError> = {
  -readonly [K in Exclude<keyof E, keyof Error>]?: E[K] | undefined;
};

/**
 * Copies a transport failure down to its name, message, `code` and own cause, so the error an injected `fetch`
 * threw can't carry the request (and with it the API key) into `util.inspect` of the error that wraps it.
 */
function scrubbed(error: unknown, depth = 0, secret = ''): unknown {
  // The SDK's own errors hold no request, and a wrapped one (the last response's error) is the contract's cause.
  if (isAlsoAskedError(error)) {
    return error;
  }
  if (!(error instanceof Error)) {
    return error === undefined || error === null
      ? error
      : new Error(
          typeof error === 'string' ? redactSecret(error, secret) : 'a non-error was thrown',
        );
  }
  const options = {
    ...(depth < 4 && error.cause !== undefined
      ? { cause: scrubbed(error.cause, depth + 1, secret) }
      : {}),
  };
  const copy =
    error instanceof TypeError
      ? new TypeError(redactSecret(error.message, secret), options)
      : new Error(redactSecret(error.message, secret), options);
  copy.name = error.name;
  if (error.stack !== undefined) {
    copy.stack = redactSecret(error.stack, secret);
  }
  const code: unknown = Reflect.get(error, 'code');
  if (typeof code === 'string') {
    Object.defineProperty(copy, 'code', { value: redactSecret(code, secret), enumerable: true });
  }
  return copy;
}

function frozen(value: readonly unknown[]): readonly unknown[] {
  return Object.freeze([...value]);
}

/**
 * Sets an error's fields as own, enumerable, read-only properties, so the error's JSON form keeps them.
 *
 * @param error - The error to set fields on.
 * @param fields - The fields; those that are `undefined` are left out.
 * @returns The error.
 */
export function setFields<E extends AlsoAskedError>(error: E, fields: ErrorFields<E>): E {
  for (const [name, value] of Object.entries<unknown>(fields)) {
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

/**
 * Creates an error and sets its fields, dropping the transport `cause` from its JSON form.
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
  fields: ErrorFields<E> = {},
  cause?: unknown,
  secret = '',
): E {
  const error =
    cause === undefined
      ? new errorClass(message)
      : new errorClass(message, { cause: scrubbed(cause, 0, secret) });
  return setFields(error, fields);
}
