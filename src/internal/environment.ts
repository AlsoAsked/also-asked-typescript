import { isRecord } from './guards.ts';

/**
 * Reads an environment variable from `process.env` or `Deno.env`, whichever the runtime has.
 *
 * @param name - The variable's name.
 * @returns The value, or `undefined` when it is unset or the runtime can't read it.
 */
export function readEnvironment(name: string): string | undefined {
  const globals: Readonly<Record<string, unknown>> = globalThis;
  const processLike = globals['process'];
  if (isRecord(processLike) && isRecord(processLike['env'])) {
    try {
      const value = processLike['env'][name];
      return typeof value === 'string' ? value : undefined;
    } catch {
      // Deno 2 has a `process` global whose `env` throws without `--allow-env`; the variable counts as unset.
      return undefined;
    }
  }
  const deno = globals['Deno'];
  if (isRecord(deno) && isRecord(deno['env']) && typeof deno['env']['get'] === 'function') {
    try {
      const value: unknown = Reflect.apply(deno['env']['get'], deno['env'], [name]);
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
