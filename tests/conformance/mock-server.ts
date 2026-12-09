/** Starts the conformance mock server for the socket pass and talks to its control routes. */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFORMANCE, type Json } from './corpus.ts';

export class MockServer {
  port = 0;
  #process: ChildProcess | undefined;
  #directory = mkdtempSync(join(tmpdir(), 'alsoasked-mock-'));

  async start(): Promise<void> {
    const portFile = join(this.#directory, 'port');
    this.#process = spawn(
      'python3',
      ['-I', '-S', `${CONFORMANCE}/mock/server.py`, '--port', '0', '--port-file', portFile],
      { stdio: 'ignore' },
    );
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (existsSync(portFile)) {
        const text = readFileSync(portFile, 'utf8').trim();
        if (text !== '') {
          this.port = Number(text);
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("the mock server didn't start");
  }

  stop(): void {
    this.#process?.kill('SIGTERM');
    rmSync(this.#directory, { recursive: true, force: true });
  }

  async #request(method: string, path: string, body?: Json): Promise<Json> {
    const response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    return (await response.json()) as Json;
  }

  async createSession(
    scenario: string,
    caseName: string | undefined,
    timeScale: number,
  ): Promise<Json> {
    return await this.#request('POST', '/_mock/sessions', {
      scenario,
      case: caseName ?? null,
      timeScale,
    });
  }

  async verdict(id: string): Promise<Json> {
    return await this.#request('GET', `/_mock/sessions/${id}`);
  }

  async closedPort(): Promise<string> {
    const body = await this.#request('GET', '/_mock/closed-port');
    return String(body.baseUrl ?? body.url);
  }
}
