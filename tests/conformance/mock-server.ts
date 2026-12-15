/** Starts the conformance mock server for the socket pass and talks to its control routes. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type MockServer as Launched, startMockServer } from '../../scripts/mock-server.ts';
import type { Json } from './corpus.ts';

export class MockServer {
  port = 0;
  #launched: Launched | undefined;
  #directory = mkdtempSync(join(tmpdir(), 'alsoasked-mock-'));

  async start(): Promise<void> {
    this.#launched = await startMockServer(this.#directory);
    this.port = Number(new URL(this.#launched.base).port);
  }

  stop(): void {
    this.#launched?.stop();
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

  /** The proxy CONNECT lines the server has seen. */
  async connects(): Promise<Json[]> {
    const body = await this.#request('GET', '/_mock/connects');
    return (body.connects ?? []) as Json[];
  }

  /** Clears the proxy CONNECT lines the server has seen. */
  async clearConnects(): Promise<void> {
    await this.#request('DELETE', '/_mock/connects');
  }
}
