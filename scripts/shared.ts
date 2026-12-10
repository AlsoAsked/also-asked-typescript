import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The repository root, with a trailing slash. */
export const root = fileURLToPath(new URL('..', import.meta.url));

/** The committed Yarn release; `.yarnrc.yml`, `mise.toml` and the workflows name the same file. */
export const yarnRelease = `${root}.yarn/releases/yarn-4.19.0.cjs`;

/**
 * Runs the committed Yarn with the pinned Node, showing its output.
 *
 * @param args - The Yarn arguments.
 * @param cwd - The directory to run in; the repository root by default.
 */
export function runYarn(args: readonly string[], cwd: string = root): void {
  execFileSync(execPath, [yarnRelease, ...args], { cwd, stdio: 'inherit' });
}

/**
 * Starts a server on a free loopback port.
 *
 * @param server - The server to listen with.
 * @returns The port.
 */
export async function listenLocal(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the server has no port');
  }
  return address.port;
}

/**
 * Closes a server and waits for it.
 *
 * @param server - The server to close.
 */
export async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}
