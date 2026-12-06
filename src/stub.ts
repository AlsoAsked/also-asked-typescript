/**
 * Returns the error every stub body throws. The arguments are accepted, and ignored, so each stub keeps its
 * real parameter names.
 *
 * @param name - The member the caller reached.
 * @param _args - The member's arguments.
 * @returns An error that names the member.
 */
export function notImplemented(name: string, ..._args: readonly unknown[]): Error {
  return new Error(`${name} is not implemented in this signature-only stub`);
}

/**
 * Rejects with the stub error once the caller has awaited, as a real asynchronous member would.
 *
 * @param name - The member the caller reached.
 * @param args - The member's arguments.
 * @returns A promise that always rejects.
 */
export async function rejectNotImplemented(
  name: string,
  ...args: readonly unknown[]
): Promise<never> {
  await Promise.resolve();
  throw notImplemented(name, ...args);
}
