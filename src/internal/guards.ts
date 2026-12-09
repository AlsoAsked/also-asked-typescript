/**
 * Narrows an unknown value to a plain record, so its members can be read without assertions.
 *
 * @param value - Any value.
 * @returns Whether it is a non-null object.
 */
export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}
