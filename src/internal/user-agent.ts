import { VERSION } from '../version.ts';
import { isRecord } from './guards.ts';

const USER_AGENT_PRODUCT = 'also-asked-typescript';

function member(source: unknown, ...path: readonly string[]): string | undefined {
  let current: unknown = source;
  for (const name of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[name];
  }
  return typeof current === 'string' ? current : undefined;
}

/** Returns the `(<runtime>/<version>)` part of the User-Agent. */
function runtimeToken(): string {
  const globals: Readonly<Record<string, unknown>> = globalThis;
  // A Worker with `nodejs_compat` also has `process.versions.node`, so the Workers marker comes first.
  if (member(globals['navigator'], 'userAgent') === 'Cloudflare-Workers') {
    return 'workers/unknown';
  }
  const bun = member(globals['process'], 'versions', 'bun');
  if (bun !== undefined) {
    return `bun/${bun}`;
  }
  const deno = member(globals['Deno'], 'version', 'deno');
  if (deno !== undefined) {
    return `deno/${deno}`;
  }
  const node = member(globals['process'], 'versions', 'node');
  if (node !== undefined) {
    return `node/${node}`;
  }
  return 'workers/unknown';
}

/**
 * Builds the User-Agent: the SDK, its version and the runtime, then the caller's suffix.
 *
 * @param suffix - The `userAgentSuffix` option, already validated.
 * @returns The header value.
 */
export function userAgent(suffix: string | undefined): string {
  const agent = `${USER_AGENT_PRODUCT}/${VERSION} (${runtimeToken()})`;
  return suffix === undefined || suffix === '' ? agent : `${agent} ${suffix}`;
}
