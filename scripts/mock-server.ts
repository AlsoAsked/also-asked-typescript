import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A running conformance mock server. */
export interface MockServer {
  /** The server's base URL, `http://127.0.0.1:<port>`. */
  readonly base: string;
  /** Stops the server. */
  stop(): void;
}

/**
 * Starts the conformance repo's mock server on a free loopback port. It needs Python 3.11 or later.
 *
 * @param directory - A directory the server may write its port file into.
 * @returns The running server.
 */
export async function startMockServer(directory: string): Promise<MockServer> {
  const portFile = join(directory, 'port');
  const child = spawn(
    'python3',
    ['-I', '-S', `${root}conformance/mock/server.py`, '--port', '0', '--port-file', portFile],
    { stdio: 'ignore' },
  );
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(portFile) && readFileSync(portFile, 'utf8').trim() !== '') {
      const port = readFileSync(portFile, 'utf8').trim();
      return {
        base: `http://127.0.0.1:${port}`,
        stop: () => {
          child.kill('SIGTERM');
        },
      };
    }
    await sleep(50);
  }
  child.kill('SIGKILL');
  throw new Error("the mock server didn't write its port");
}
